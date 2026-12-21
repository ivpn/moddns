package filter

import (
	"context"
	"net"
	"testing"

	"github.com/AdguardTeam/dnsproxy/proxy"
	"github.com/ivpn/dns/libs/logging"
	"github.com/ivpn/dns/proxy/config"
	"github.com/ivpn/dns/proxy/mocks"
	"github.com/ivpn/dns/proxy/model"
	"github.com/ivpn/dns/proxy/requestcontext"
	"github.com/miekg/dns"
	"github.com/rs/zerolog"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/mock"
)

func block(value string) map[string]string {
	return map[string]string{"action": ACTION_BLOCK, "value": value, "syntax": "domain"}
}

func allow(value string) map[string]string {
	return map[string]string{"action": ACTION_ALLOW, "value": value, "syntax": "domain"}
}

func precedenceReqCtx(rules []map[string]string) *requestcontext.RequestContext {
	return &requestcontext.RequestContext{
		ProfileId:   "test-profile",
		CustomRules: rules,
		Logger:      logging.NewFactory(zerolog.Disabled).ForProfile("test-profile", true),
	}
}

// reversed returns the rules in the opposite order: precedence must not depend
// on rule order (Section J, Z24).
func reversed(rules []map[string]string) []map[string]string {
	out := make([]map[string]string, len(rules))
	for i, r := range rules {
		out[len(rules)-1-i] = r
	}
	return out
}

// specRef: Z1 Z2 Z3 Z4 Z5 Z6 Z7 Z8 Z9 Z10 Z11 Z12 Z13 Z14 Z24 Z25 N7
func TestDomainCustomRulePrecedence(t *testing.T) {
	tests := []struct {
		specRef string
		rules   []map[string]string
		query   string
		want    model.Decision
	}{
		{"Z1", []map[string]string{block("*.example.com"), allow("*.ok.example.com")}, "ok.example.com", model.DecisionAllow},
		{"Z1", []map[string]string{block("*.example.com"), allow("ok.example.com")}, "ok.example.com", model.DecisionAllow},
		{"Z2", []map[string]string{block("*.example.com"), allow("*.ok.example.com")}, "x.ok.example.com", model.DecisionAllow},
		{"Z3", []map[string]string{block("*.example.com"), allow("*.ok.example.com")}, "other.example.com", model.DecisionBlock},
		{"Z4", []map[string]string{allow("*.example.com"), block("*.ads.example.com")}, "ads.example.com", model.DecisionBlock},
		{"Z4", []map[string]string{allow("*.example.com"), block("ads.example.com")}, "ads.example.com", model.DecisionBlock},
		{"Z5", []map[string]string{allow("*.example.com"), block("*.ads.example.com")}, "www.example.com", model.DecisionAllow},
		{"Z6", []map[string]string{block("*.example.com"), allow("*.example.com")}, "a.example.com", model.DecisionAllow},
		{"Z6", []map[string]string{block("*.example.com"), allow(".example.com")}, "example.com", model.DecisionAllow},
		{"Z7", []map[string]string{block("example.com"), allow("example.com")}, "example.com", model.DecisionAllow},
		{"Z7", []map[string]string{block("example.com"), allow("*.example.com")}, "example.com", model.DecisionAllow},
		{"Z8", []map[string]string{block("example.com"), allow("www.example.com")}, "example.com", model.DecisionBlock},
		{"Z9", []map[string]string{allow("*.example.com"), block("*.cdn.example.com")}, "img.cdn.example.com", model.DecisionBlock},
		{"Z10", []map[string]string{block("*.example.com"), allow("*.cdn.example.com")}, "img.cdn.example.com", model.DecisionAllow},
		{"Z11", []map[string]string{allow("*.example.com"), block("*ads*")}, "ads.example.com", model.DecisionBlock},
		{"Z11", []map[string]string{allow("*.example.com"), block("ads*.example.com")}, "ads1.example.com", model.DecisionBlock},
		{"Z12", []map[string]string{block("*ads*"), allow("*.ads.example.com")}, "ads.example.com", model.DecisionAllow},
		{"Z12", []map[string]string{block("*ads*"), allow("*.downloads.example.com")}, "downloads.example.com", model.DecisionAllow},
		{"Z13", []map[string]string{block("*ads*"), allow("*download*")}, "downloads.example.com", model.DecisionAllow},
		{"Z14", []map[string]string{block("example.*"), allow("*.example.com")}, "example.com", model.DecisionAllow},
		{"Z14", []map[string]string{allow("example.*"), block("*.example.com")}, "example.com", model.DecisionBlock},
		{"Z25", []map[string]string{block("*example.com"), allow("*.cdn.example.com")}, "img.cdn.example.com", model.DecisionAllow},
		{"Z25", []map[string]string{block("*example.com"), allow("*.cdn.example.com")}, "badexample.com", model.DecisionBlock},
		{"Z25", []map[string]string{allow("*example.com"), block("*ads*")}, "ads.example.com", model.DecisionBlock},
		{"Z25", []map[string]string{block("*ads*"), allow("*ads.example.com")}, "ads.example.com", model.DecisionAllow},
		{"N7", []map[string]string{block("*.EXAMPLE.com"), allow("*.Ok.Example.Com")}, "OK.example.COM", model.DecisionAllow},
	}

	f := NewDomainFilter(&proxy.Proxy{}, nil, nil)
	for _, tt := range tests {
		for _, order := range []string{"given", "reversed"} {
			rules := tt.rules
			if order == "reversed" {
				rules = reversed(rules)
			}
			t.Run(tt.specRef+"/"+tt.query+"/"+order, func(t *testing.T) {
				msg := new(dns.Msg)
				msg.SetQuestion(tt.query+".", dns.TypeA)
				got, err := f.filterCustomRules(context.Background(), precedenceReqCtx(rules), &proxy.DNSContext{Req: msg})
				assert.NoError(t, err)
				assert.Equal(t, tt.want, got.Decision, "specRef: %s", tt.specRef)
				assert.Equal(t, TierCustomRules, got.Tier)
			})
		}
	}
}

// specRef: Z15 Z16 Z17 Z18 Z19 Z24
func TestIPCustomRulePrecedence(t *testing.T) {
	ipRule := func(action, value string) map[string]string {
		return map[string]string{"action": action, "value": value, "syntax": "ip4_addr"}
	}
	asnRule := func(action, value string) map[string]string {
		return map[string]string{"action": action, "value": value, "syntax": "asn"}
	}

	tests := []struct {
		specRef string
		rules   []map[string]string
		answer  []string
		want    model.Decision
	}{
		{"Z15", []map[string]string{ipRule(ACTION_BLOCK, "1.2.3.4"), ipRule(ACTION_ALLOW, "1.2.3.4")}, []string{"1.2.3.4"}, model.DecisionAllow},
		{"Z16", []map[string]string{asnRule(ACTION_BLOCK, "AS15169"), ipRule(ACTION_ALLOW, "8.8.8.8")}, []string{"8.8.8.8"}, model.DecisionAllow},
		{"Z17", []map[string]string{asnRule(ACTION_ALLOW, "AS15169"), ipRule(ACTION_BLOCK, "8.8.8.8")}, []string{"8.8.8.8"}, model.DecisionBlock},
		{"Z18", []map[string]string{asnRule(ACTION_BLOCK, "AS15169"), ipRule(ACTION_ALLOW, "8.8.8.8")}, []string{"8.8.8.8", "8.8.4.4"}, model.DecisionBlock},
		{"Z18", []map[string]string{ipRule(ACTION_ALLOW, "1.1.1.1"), ipRule(ACTION_BLOCK, "2.2.2.2")}, []string{"1.1.1.1", "2.2.2.2"}, model.DecisionBlock},
		{"Z19", []map[string]string{asnRule(ACTION_BLOCK, "AS15169"), asnRule(ACTION_ALLOW, "15169")}, []string{"8.8.8.8"}, model.DecisionAllow},
	}

	for _, tt := range tests {
		for _, order := range []string{"given", "reversed"} {
			rules := tt.rules
			if order == "reversed" {
				rules = reversed(rules)
			}
			t.Run(tt.specRef+"/"+order, func(t *testing.T) {
				asn := mocks.NewASNLookup(t)
				asn.On("ASN", mock.Anything).Return(uint(15169), nil).Maybe()
				f := NewIPFilter(&proxy.Proxy{}, nil, nil, asn, nil, nil)

				req := new(dns.Msg)
				req.SetQuestion("example.com.", dns.TypeA)
				res := new(dns.Msg)
				res.SetReply(req)
				for _, ip := range tt.answer {
					res.Answer = append(res.Answer, &dns.A{
						Hdr: dns.RR_Header{Name: "example.com.", Rrtype: dns.TypeA, Class: dns.ClassINET, Ttl: 60},
						A:   net.ParseIP(ip),
					})
				}
				got, err := f.filterCustomRules(context.Background(), precedenceReqCtx(rules), &proxy.DNSContext{Req: req, Res: res})
				assert.NoError(t, err)
				assert.Equal(t, tt.want, got.Decision, "specRef: %s", tt.specRef)
			})
		}
	}
}

// specRef: Z20 Z21 Z24
func TestCNAMECustomRulePrecedence(t *testing.T) {
	tests := []struct {
		specRef string
		rules   []map[string]string
		chain   []string
		want    model.Decision
	}{
		{"Z20", []map[string]string{block("*.tracker.com"), allow("*.x.tracker.com")}, []string{"x.tracker.com"}, model.DecisionAllow},
		{"Z21", []map[string]string{allow("*.akamai.net"), block("*.tracker.com")}, []string{"x.tracker.com", "a.akamai.net"}, model.DecisionBlock},
	}

	for _, tt := range tests {
		for _, order := range []string{"given", "reversed"} {
			rules := tt.rules
			if order == "reversed" {
				rules = reversed(rules)
			}
			t.Run(tt.specRef+"/"+order, func(t *testing.T) {
				// A custom-rule decision never reaches the blocklist lookup.
				f := NewIPFilter(&proxy.Proxy{}, mocks.NewCache(t), nil, nil, nil,
					&config.FilteringConfig{CNAMEUncloakingEnabled: true})
				res := buildCNAMEChainResponse("www.shop.example", dns.TypeA, tt.chain, "1.2.3.4")
				req := new(dns.Msg)
				req.SetQuestion(res.Question[0].Name, res.Question[0].Qtype)
				got, err := f.filterCNAME(context.Background(), precedenceReqCtx(rules), &proxy.DNSContext{Req: req, Res: res})
				assert.NoError(t, err)
				assert.Equal(t, tt.want, got.Decision, "specRef: %s", tt.specRef)
				assert.Equal(t, TierCustomRules, got.Tier)
			})
		}
	}
}
