package model

import (
	"encoding/json"
	"testing"
	"time"
)

// tableRef: api-endpoint-behaviour #H7
func TestBlocklistIsStale(t *testing.T) {
	now := time.Date(2026, 12, 2, 12, 0, 0, 0, time.UTC)
	at := func(d time.Duration) *time.Time { ts := now.Add(-d); return &ts }
	day := 24 * time.Hour

	tests := []struct {
		name    string
		changed *time.Time
		after   int
		want    bool
	}{
		{"unknown content time is never stale", nil, 30, false},
		{"within the threshold", at(29 * day), 30, false},
		{"exactly at the threshold is not stale yet", at(30 * day), 30, false},
		{"past the threshold", at(30*day + time.Second), 30, true},
		{"long past a slow list's threshold", at(400 * day), 365, true},
		{"no threshold known is never stale", at(400 * day), 0, false},
		{"content time in the future is not stale", at(-day), 30, false},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			b := Blocklist{ContentChangedAt: tt.changed, StaleAfterDays: tt.after}
			if got := b.IsStale(now); got != tt.want {
				t.Errorf("IsStale() = %v, want %v", got, tt.want)
			}
		})
	}
}

// tableRef: api-endpoint-behaviour #H7 - the freshness fields are part of the
// response; an unknown content time is omitted rather than sent as year 1.
func TestBlocklistJSON_FreshnessFields(t *testing.T) {
	changed := time.Date(2026, 7, 18, 1, 36, 51, 0, time.UTC)
	out, err := json.Marshal(Blocklist{ContentChangedAt: &changed, StaleAfterDays: 30, Stale: true})
	if err != nil {
		t.Fatal(err)
	}
	var m map[string]any
	if err := json.Unmarshal(out, &m); err != nil {
		t.Fatal(err)
	}
	if m["content_changed_at"] != "2026-07-18T01:36:51Z" || m["stale_after_days"] != float64(30) || m["stale"] != true {
		t.Errorf("unexpected freshness fields: %s", out)
	}

	out, err = json.Marshal(Blocklist{})
	if err != nil {
		t.Fatal(err)
	}
	m = map[string]any{}
	_ = json.Unmarshal(out, &m)
	if _, ok := m["content_changed_at"]; ok {
		t.Errorf("zero content time was serialized: %s", out)
	}
	if m["stale"] != false {
		t.Errorf("stale missing or not false: %s", out)
	}
}
