package filter

import (
	"context"
	"github.com/ivpn/dns/libs/filterreasons"
	"strings"

	"github.com/AdguardTeam/dnsproxy/proxy"
	"github.com/getsentry/sentry-go"
	"github.com/ivpn/dns/proxy/model"
	"github.com/ivpn/dns/proxy/requestcontext"
	"github.com/miekg/dns"
)

// extractCNAMETargets returns the deduplicated, lowercased CNAME target names
// from an answer section, trailing dots stripped. The QNAME itself is excluded
// — the domain phase already judged it pre-resolve.
func extractCNAMETargets(answers []dns.RR, qname string) []string {
	var targets []string
	var seen map[string]struct{}
	q := strings.ToLower(strings.TrimSuffix(qname, "."))
	for _, rr := range answers {
		cname, ok := rr.(*dns.CNAME)
		if !ok {
			continue
		}
		t := strings.ToLower(strings.TrimSuffix(cname.Target, "."))
		if t == "" || t == q {
			continue
		}
		if seen == nil {
			seen = make(map[string]struct{}, 2)
		}
		if _, dup := seen[t]; dup {
			continue
		}
		seen[t] = struct{}{}
		targets = append(targets, t)
	}
	return targets
}

// filterCNAME uncloaks CNAME chains: every target name in the answer is
// re-checked against the profile's subscribed blocklists and custom domain
// rules, closing the gap where a first-party QNAME hides a third-party tracker
// behind a CNAME. Always-on; spec: proxy-filtering-behaviour.md Section F.
//
// The stage returns a single StageResult: custom rules decide first, with the
// custom-rule precedence of spec Section J, and blocklist lookups are skipped
// once a custom rule has decided, because a custom result (T200) outranks a
// blocklist Block (T100).
func (f *IPFilter) filterCNAME(ctx context.Context, reqCtx *requestcontext.RequestContext, dctx *proxy.DNSContext) (*model.StageResult, error) {
	defer sentry.Recover()

	result := &model.StageResult{Decision: model.DecisionNone, Tier: TierBlocklists}
	// Operator master switch (spec F/U14): explicit CNAME_UNCLOAKING_ENABLED=false
	// makes the stage inert; nil config means defaults (enabled).
	if f.FilteringConfig != nil && !f.FilteringConfig.CNAMEUncloakingEnabled {
		return result, nil
	}
	if dctx == nil || dctx.Res == nil {
		return result, nil
	}
	targets := extractCNAMETargets(dctx.Res.Answer, dctx.Req.Question[0].Name)
	if len(targets) == 0 {
		return result, nil
	}

	// Each target is decided on its own; any blocked target blocks the chain
	// (spec Section J).
	allowMatched, blockMatched := false, false
	for _, target := range targets {
		p := newPrecedence()
		for _, hash := range reqCtx.CustomRules {
			if rank := domainMatchRank(&f.patternCache, target, hash["value"]); rank != rankNone {
				p.add(hash["action"], rank)
			}
		}
		switch p.decision() {
		case model.DecisionBlock:
			blockMatched = true
		case model.DecisionAllow:
			allowMatched = true
		}
	}
	if allowMatched || blockMatched {
		result.Tier = TierCustomRules
		result.Reasons = []string{filterreasons.CustomRules, filterreasons.CnameUncloaking}
		if blockMatched {
			result.Decision = model.DecisionBlock
		} else {
			result.Decision = model.DecisionAllow
		}
		reqCtx.Logger.Debug().
			Str("reasons", filterreasons.CustomRules+","+filterreasons.CnameUncloaking).
			Str("decision", string(result.Decision)).
			Str("qtype", dns.TypeToString[dctx.Req.Question[0].Qtype]).
			Msg("CNAME target matched custom rule")
		return result, nil
	}

	for _, target := range targets {
		match, err := matchDomainAgainstBlocklists(ctx, f.Cache, reqCtx, reqCtx.Blocklists, target)
		if err != nil {
			return nil, err
		}
		if match == nil {
			continue
		}
		e := reqCtx.Logger.Debug().
			Str("reasons", filterreasons.Blocklists+","+filterreasons.CnameUncloaking).
			Str("blocklist", match.blocklistID).
			Str("qtype", dns.TypeToString[dctx.Req.Question[0].Qtype])
		reqCtx.AddDomain(e, dctx.Req.Question[0].Name).Msg("CNAME target blocked")
		result.Decision = model.DecisionBlock
		result.Tier = TierBlocklists
		result.Reasons = append(result.Reasons, filterreasons.BlocklistPrefix+match.blocklistID)
		if match.viaParent {
			result.Reasons = append(result.Reasons, filterreasons.BlocklistsSubdomains)
		}
		result.Reasons = append(result.Reasons, filterreasons.CnameUncloaking)
		return result, nil
	}
	return result, nil
}
