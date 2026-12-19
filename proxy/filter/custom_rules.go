package filter

import (
	"context"
	"github.com/ivpn/dns/libs/filterreasons"
	"net"
	"regexp"
	"strconv"
	"strings"
	"sync"

	"github.com/AdguardTeam/dnsproxy/proxy"
	"github.com/getsentry/sentry-go"
	"github.com/ivpn/dns/proxy/model"
	"github.com/ivpn/dns/proxy/requestcontext"
	"github.com/miekg/dns"
	"github.com/rs/zerolog/log"
)

const (
	ACTION_ALLOW = "allow"
	ACTION_BLOCK = "block"
	WILDCARD     = "*"
)

// Specificity ranks for custom-rule precedence (proxy-filtering-behaviour.md
// Section J). A higher rank wins; within the wildcard and keyword ranks the
// pattern's literal (non-'*') character count is added, so a longer suffix or
// keyword is the more specific rule. Every literal of a matching pattern
// consumes a character of the query name (at most 255 octets, RFC 1035
// §2.3.4), so literal counts stay far below rankStep.
const (
	rankNone        = -1
	rankStep        = 1 << 12
	rankWildcard    = 1 * rankStep // "*.root" or "*root" covering a longer name, "base.*"
	rankKeyword     = 2 * rankStep // "*frag*" and other free-form wildcards
	rankNamesDomain = 3 * rankStep // exact pattern, or "*.root" queried as root

	rankASN = 1
	rankIP  = 2
)

// precedence tracks the most specific matching Allow and Block rule of one
// name or address. A tie goes to Allow.
type precedence struct {
	allow, block int
}

func newPrecedence() precedence {
	return precedence{allow: rankNone, block: rankNone}
}

func (p *precedence) add(action string, rank int) {
	switch action {
	case ACTION_ALLOW:
		p.allow = max(p.allow, rank)
	case ACTION_BLOCK:
		p.block = max(p.block, rank)
	}
}

func (p precedence) decision() model.Decision {
	switch {
	case p.allow != rankNone && p.allow >= p.block:
		return model.DecisionAllow
	case p.block != rankNone:
		return model.DecisionBlock
	default:
		return model.DecisionNone
	}
}

// matchDomain checks if the domain matches the pattern, handling wildcards
// and special domain formats used in custom rules.
//
// Rules:
//   - "ads.com"      => matches only ads.com
//   - "*.ads.com"    => matches ads.com and all its subdomains
//   - ".ads.com"     => treated as "*.ads.com" (same as above)
//   - "ads.*"        => matches any name starting with "ads." (ads.com, ads.example.com), but not the bare "ads" and not sub.ads.com
//   - "*ads*"        => matches any domain containing "ads" as a substring
func (f *DomainFilter) matchDomain(domain, pattern string) bool {
	return matchDomainPattern(&f.patternCache, domain, pattern)
}

// matchDomainPattern is the phase-independent core of matchDomain; patternCache
// caches compiled regexes for wildcard patterns that need the regex fallback.
func matchDomainPattern(patternCache *sync.Map, domain, pattern string) bool {
	return domainMatchRank(patternCache, strings.ToLower(domain), pattern) != rankNone
}

// domainMatchRank returns how specifically pattern matches domain, or rankNone
// when it does not match. domain must already be lowercase (RFC 4343).
func domainMatchRank(patternCache *sync.Map, domain, pattern string) int {
	pattern = strings.ToLower(pattern)

	if pattern == "" {
		return rankNone
	}

	// Support ".example.com" syntax by treating it as "*.example.com".
	if strings.HasPrefix(pattern, ".") {
		pattern = "*" + pattern
	}

	// No wildcard => exact match only.
	if !strings.Contains(pattern, WILDCARD) {
		if domain == pattern {
			return rankNamesDomain
		}
		return rankNone
	}

	literals := len(pattern) - strings.Count(pattern, WILDCARD)

	// "*.example.com" (and the ".example.com" equivalent above) matches the
	// root domain and any subdomain.
	if strings.HasPrefix(pattern, "*.") && !strings.Contains(pattern[2:], WILDCARD) {
		if domain == pattern[2:] {
			return rankNamesDomain
		}
		if strings.HasSuffix(domain, pattern[1:]) {
			return rankWildcard + literals
		}
		return rankNone
	}

	// Fast path for "example.*": matches any name starting with "example.",
	// but not the bare base and not names where it is a later label.
	if strings.HasSuffix(pattern, ".*") {
		base := pattern[:len(pattern)-2]
		if base == "" || strings.Contains(base, WILDCARD) {
			return rankNone
		}
		if len(domain) > len(base) && domain[len(base)] == '.' && strings.HasPrefix(domain, base) {
			return rankWildcard + literals
		}
		return rankNone
	}

	// "*example.com": a single leading wildcard anchors a suffix, like "*.root"
	// without the label boundary.
	if strings.HasPrefix(pattern, WILDCARD) && strings.Count(pattern, WILDCARD) == 1 {
		suffix := pattern[1:]
		if domain == suffix {
			return rankNamesDomain
		}
		if strings.HasSuffix(domain, suffix) {
			return rankWildcard + literals
		}
		return rankNone
	}

	// Fast path for contains wildcard like "*example*" when the only wildcards
	// are the leading and trailing asterisks.
	if strings.HasPrefix(pattern, WILDCARD) && strings.HasSuffix(pattern, WILDCARD) && strings.Count(pattern, WILDCARD) == 2 {
		needle := pattern[1 : len(pattern)-1]
		if needle == "" || !strings.Contains(domain, needle) {
			return rankNone
		}
		return rankKeyword + literals
	}

	// For all other wildcard patterns, fall back to regex-based matching.
	var re *regexp.Regexp
	if cached, ok := patternCache.Load(pattern); ok {
		re = cached.(*regexp.Regexp)
	} else {
		regexPattern := "^" + strings.ReplaceAll(regexp.QuoteMeta(pattern), "\\*", ".*") + "$"
		compiled, err := regexp.Compile(regexPattern)
		if err != nil {
			log.Error().Err(err).Str("pattern", pattern).Msg("Error compiling pattern")
			return rankNone
		}
		patternCache.Store(pattern, compiled)
		re = compiled
	}
	if !re.MatchString(domain) {
		return rankNone
	}
	return rankKeyword + literals
}

// filterCustomRules decides the query name against the profile's custom rules
// before the DNS request is sent: the most specific matching rule wins, a tie
// goes to Allow (spec Section J).
func (f *DomainFilter) filterCustomRules(ctx context.Context, reqCtx *requestcontext.RequestContext, dctx *proxy.DNSContext) (*model.StageResult, error) {
	defer sentry.Recover()

	question := dctx.Req.Question[0].Name
	fqdn, _ := strings.CutSuffix(question, ".")
	fqdn = strings.ToLower(fqdn)

	result := &model.StageResult{Decision: model.DecisionNone, Tier: TierCustomRules}
	p := newPrecedence()
	var allowPattern, blockPattern string

	for _, hash := range reqCtx.CustomRules {
		rank := domainMatchRank(&f.patternCache, fqdn, hash["value"])
		if rank == rankNone {
			continue
		}
		switch hash["action"] {
		case ACTION_ALLOW:
			if rank > p.allow {
				allowPattern = hash["value"]
			}
		case ACTION_BLOCK:
			if rank > p.block {
				blockPattern = hash["value"]
			}
		}
		p.add(hash["action"], rank)
		// Nothing outranks an Allow that names the domain, and ties go to Allow.
		if p.allow == rankNamesDomain {
			break
		}
	}

	switch p.decision() {
	case model.DecisionAllow:
		e := reqCtx.Logger.Debug().
			Str("reason", filterreasons.CustomRules)
		reqCtx.MaybeDomain(e, "pattern", allowPattern)
		reqCtx.AddDomain(e, question).Msg("Domain allowed")
		result.Decision = model.DecisionAllow
		result.Reasons = append(result.Reasons, filterreasons.CustomRules)
	case model.DecisionBlock:
		e := reqCtx.Logger.Debug().
			Str("reason", filterreasons.CustomRules).
			Str("protocol", string(dctx.Proto)).
			Str("qtype", dns.TypeToString[dctx.Req.Question[0].Qtype])
		reqCtx.MaybeDomain(e, "pattern", blockPattern)
		reqCtx.AddDomain(e, question).Msg("Domain blocked")
		result.Decision = model.DecisionBlock
		result.Reasons = append(result.Reasons, filterreasons.CustomRules)
	}

	return result, nil
}

// filterCustomRules decides the answer against the profile's IP and ASN custom
// rules after the DNS request is sent. Each address is decided on its own (an
// IP rule outranks an ASN rule, a tie goes to Allow); any blocked address
// blocks the answer (spec Section J).
func (f *IPFilter) filterCustomRules(ctx context.Context, reqCtx *requestcontext.RequestContext, dctx *proxy.DNSContext) (*model.StageResult, error) {
	defer sentry.Recover()

	result := &model.StageResult{Decision: model.DecisionNone, Tier: TierCustomRules}
	allowMatched := false
	blockMatched := false

	if dctx == nil || dctx.Res == nil {
		return result, nil
	}

	ips := extractIPsFromAnswer(dctx.Res.Answer)
	if len(ips) == 0 {
		return result, nil
	}

	type asnRule struct {
		asn    uint
		action string
	}
	var ipRules []map[string]string
	var asnRules []asnRule
	for _, hash := range reqCtx.CustomRules {
		syntax := hash["syntax"]
		switch {
		case syntax == "":
			log.Debug().Msg("Old custom rule detected, syntax is empty")
		case strings.Contains(syntax, "ip"):
			ipRules = append(ipRules, hash)
		case syntax == "asn" && f.ASNLookup != nil:
			ruleASN, ok := parseCustomRuleASN(hash["value"])
			if !ok {
				log.Debug().Str("value", hash["value"]).Msg("Invalid ASN custom rule value")
				continue
			}
			asnRules = append(asnRules, asnRule{asn: ruleASN, action: hash["action"]})
		}
	}
	if len(ipRules) == 0 && len(asnRules) == 0 {
		return result, nil
	}

	for _, ip := range ips {
		p := newPrecedence()
		for _, hash := range ipRules {
			if f.matchIPRule(reqCtx, ip, hash) {
				p.add(hash["action"], rankIP)
			}
		}
		if len(asnRules) > 0 {
			if asn := f.lookupASN(ip); asn != 0 {
				for _, r := range asnRules {
					if r.asn == asn {
						log.Debug().Str("reason", filterreasons.CustomRules).Uint("asn", asn).Str("action", r.action).Msg("ASN matched custom rule")
						p.add(r.action, rankASN)
					}
				}
			}
		}
		switch p.decision() {
		case model.DecisionBlock:
			blockMatched = true
		case model.DecisionAllow:
			allowMatched = true
		}
	}

	if blockMatched {
		result.Decision = model.DecisionBlock
		result.Reasons = append(result.Reasons, filterreasons.CustomRules)
		return result, nil
	}
	if allowMatched {
		result.Decision = model.DecisionAllow
		result.Reasons = append(result.Reasons, filterreasons.CustomRules)
		return result, nil
	}

	return result, nil
}

func parseCustomRuleASN(value string) (uint, bool) {
	trimmed := strings.TrimSpace(value)
	if trimmed == "" {
		return 0, false
	}

	upper := strings.ToUpper(trimmed)
	if strings.HasPrefix(upper, "AS") {
		trimmed = strings.TrimSpace(trimmed[2:])
	}
	if trimmed == "" {
		return 0, false
	}

	parsed, err := strconv.ParseUint(trimmed, 10, 32)
	if err != nil || parsed == 0 {
		return 0, false
	}
	return uint(parsed), true
}

// lookupASN returns the ASN of ip, or 0 when it is unknown.
func (f *IPFilter) lookupASN(ip net.IP) uint {
	if ip == nil {
		return 0
	}
	asn, err := f.ASNLookup.ASN(ip)
	if err != nil {
		return 0
	}
	return asn
}

// matchIPRule reports whether hash is an IP rule for ip.
func (f *IPFilter) matchIPRule(reqCtx *requestcontext.RequestContext, ip net.IP, hash map[string]string) bool {
	if ip == nil || !ip.Equal(net.ParseIP(hash["value"])) {
		return false
	}
	switch hash["action"] {
	case ACTION_BLOCK, ACTION_ALLOW:
	default:
		return false
	}
	// Answer IPs are DNS response content - gated like domains.
	e := reqCtx.Logger.Debug().Str("reason", filterreasons.CustomRules).Str("action", hash["action"])
	reqCtx.MaybeDomain(e, "pattern", hash["value"])
	reqCtx.MaybeDomain(e, "ip", ip.String()).Msg("IP matched custom rule")
	return true
}
