package service

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"testing"
	"time"

	"github.com/ivpn/dns/blocklists/internal/metrics"
	"github.com/ivpn/dns/blocklists/model"
)

// freshnessMetrics records the content-age gauges.
type freshnessMetrics struct {
	metrics.NoopUpdates
	contentChanged map[string]time.Time
	staleAfter     map[string]time.Duration
}

func newFreshnessMetrics() *freshnessMetrics {
	return &freshnessMetrics{contentChanged: map[string]time.Time{}, staleAfter: map[string]time.Duration{}}
}

func (f *freshnessMetrics) SetContentChanged(source string, ts time.Time) {
	f.contentChanged[source] = ts
}

func (f *freshnessMetrics) SetStaleAfter(source string, d time.Duration) {
	f.staleAfter[source] = d
}

// specRef: #K1 - the hash covers the published set, so line order and
// duplicates do not change it, while any domain or exception change does.
func TestContentHash(t *testing.T) {
	base := contentHash([]string{"a.com", "b.com"}, []string{"x.com"})
	if got := contentHash([]string{"b.com", "a.com", "a.com"}, []string{"x.com"}); got != base {
		t.Errorf("order/duplicates changed the hash: %s != %s", got, base)
	}
	if got := contentHash([]string{"a.com", "c.com"}, []string{"x.com"}); got == base {
		t.Error("a changed domain did not change the hash")
	}
	if got := contentHash([]string{"a.com", "b.com"}, nil); got == base {
		t.Error("a removed exception did not change the hash")
	}
	// A domain must not be able to move between the two sets unnoticed.
	if contentHash([]string{"a.com"}, []string{"b.com"}) == contentHash([]string{"a.com", "b.com"}, nil) {
		t.Error("moving a domain from exceptions to domains did not change the hash")
	}
}

func TestNextContentChange(t *testing.T) {
	now := time.Date(2026, 12, 2, 12, 0, 0, 0, time.UTC)
	header := time.Date(2026, 7, 18, 1, 36, 51, 0, time.UTC)
	earlier := time.Date(2026, 11, 1, 0, 0, 0, 0, time.UTC)

	tests := []struct {
		specRef string
		name    string
		prev    *model.BlocklistMetadata
		hash    string
		header  time.Time
		want    time.Time
	}{
		{"K2", "hash changed", &model.BlocklistMetadata{ContentHash: "old", ContentChangedAt: earlier}, "new", header, now},
		{"K3", "hash unchanged keeps the stored time even with a newer header", &model.BlocklistMetadata{ContentHash: "h", ContentChangedAt: earlier}, "h", now, earlier},
		{"K4", "first observation seeds from the header date", nil, "h", header, header},
		{"K4", "stored metadata without a hash counts as first observation", &model.BlocklistMetadata{Entries: 10}, "h", header, header},
		{"K4", "first observation without a header date seeds now", nil, "h", time.Time{}, now},
		{"K5", "future header date is ignored", nil, "h", now.Add(48 * time.Hour), now},
		{"K3", "same hash but no stored time falls back to now", &model.BlocklistMetadata{ContentHash: "h"}, "h", header, now},
	}
	for _, tt := range tests {
		t.Run(tt.specRef+"/"+tt.name, func(t *testing.T) {
			if got := nextContentChange(tt.prev, tt.hash, tt.header, now); !got.Equal(tt.want) {
				t.Errorf("nextContentChange() = %v, want %v", got, tt.want)
			}
		})
	}
}

// serveList serves a plain-domains list whose header date and body are
// swapped between runs.
func serveList(t *testing.T, header *string, body *string) string {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		if *header != "" {
			fmt.Fprintf(w, "# Last modified: %s\n", *header)
		}
		fmt.Fprint(w, *body)
	}))
	t.Cleanup(srv.Close)
	return srv.URL
}

// specRef: #K2 #K3 #K4 #K8 - end to end through processBlocklist: the first
// publish seeds from the header, a header-only change keeps the time, a
// domain change moves it to now, and each publish exports both gauges.
func TestProcessBlocklist_ContentChangedAt(t *testing.T) {
	header := "2026-07-18 01:36:51 UTC"
	body := "a.example.com\nb.example.com\n"
	url := serveList(t, &header, &body)

	m := newFreshnessMetrics()
	svc, store := newCoordService(m, nil, nil)
	src := coordSource("blp_k", "0 * * * *", url)
	src.StaleAfterDays = 30

	// First observation: seeded from the header date.
	meta, err := svc.ProcessBlocklist(src)
	if err != nil {
		t.Fatalf("first run: %v", err)
	}
	wantSeed := time.Date(2026, 7, 18, 1, 36, 51, 0, time.UTC)
	if !meta.ContentChangedAt.Equal(wantSeed) {
		t.Fatalf("first run ContentChangedAt = %v, want header date %v", meta.ContentChangedAt, wantSeed)
	}
	if meta.ContentHash == "" {
		t.Fatal("first run stored no content hash")
	}
	if got := m.contentChanged["blp_k"]; !got.Equal(wantSeed) {
		t.Errorf("content-changed gauge = %v, want %v", got, wantSeed)
	}
	if got := m.staleAfter["blp_k"]; got != 30*24*time.Hour {
		t.Errorf("stale-after gauge = %v, want 720h", got)
	}

	// Header date moves, domains (reordered) do not: time unchanged.
	store.metadata = []model.BlocklistMetadata{*meta}
	header = "2026-12-01 00:00:00 UTC"
	body = "b.example.com\na.example.com\n"
	meta2, err := svc.ProcessBlocklist(src)
	if err != nil {
		t.Fatalf("second run: %v", err)
	}
	if !meta2.ContentChangedAt.Equal(wantSeed) {
		t.Errorf("header-only change moved ContentChangedAt to %v", meta2.ContentChangedAt)
	}

	// A domain is added: time moves to now.
	store.metadata = []model.BlocklistMetadata{*meta2}
	body = "a.example.com\nb.example.com\nc.example.com\n"
	before := time.Now().UTC()
	meta3, err := svc.ProcessBlocklist(src)
	if err != nil {
		t.Fatalf("third run: %v", err)
	}
	if meta3.ContentChangedAt.Before(before) {
		t.Errorf("content change did not move ContentChangedAt: %v", meta3.ContentChangedAt)
	}
}

// specRef: #K6 - a rejected swap publishes nothing, so the stored content
// time is not touched.
func TestProcessBlocklist_RejectedSwapKeepsContentTime(t *testing.T) {
	header := ""
	body := "# nothing here\n"
	url := serveList(t, &header, &body)

	earlier := time.Date(2026, 9, 3, 0, 0, 0, 0, time.UTC)
	stored := []model.BlocklistMetadata{{BlocklistID: "blp_r", Entries: 100, ContentHash: "h", ContentChangedAt: earlier}}
	svc, store := newCoordService(newFreshnessMetrics(), nil, stored)

	if _, err := svc.ProcessBlocklist(coordSource("blp_r", "0 * * * *", url)); err == nil {
		t.Fatal("empty list was published")
	}
	if len(store.upserted) != 0 {
		t.Errorf("rejected swap upserted metadata: %+v", store.upserted)
	}
}

// specRef: #K8 - a failing refresh still exports the stored content age, so
// a source whose upstream broke keeps its series after a restart and the
// stale alert can fire.
func TestProcessBlocklist_FailureExportsStoredContentAge(t *testing.T) {
	header := ""
	body := "# nothing here\n"
	url := serveList(t, &header, &body)

	earlier := time.Date(2026, 9, 3, 0, 0, 0, 0, time.UTC)
	stored := []model.BlocklistMetadata{{BlocklistID: "blp_e", Entries: 100, ContentHash: "h", ContentChangedAt: earlier, StaleAfterDays: 30}}
	m := newFreshnessMetrics()
	svc, _ := newCoordService(m, nil, stored)

	if _, err := svc.ProcessBlocklist(coordSource("blp_e", "0 * * * *", url)); err == nil {
		t.Fatal("empty list was published")
	}
	if got := m.contentChanged["blp_e"]; !got.Equal(earlier) {
		t.Errorf("content-changed gauge = %v, want %v", got, earlier)
	}
	if got := m.staleAfter["blp_e"]; got != 30*24*time.Hour {
		t.Errorf("stale-after gauge = %v, want 720h", got)
	}
}

// specRef: #K10 - metadata published before the freshness fields existed gets
// them from a refresh that keeps failing: the content time is the stored
// upstream date of the content still served, and the threshold comes from the
// source. A list frozen by the shrink gate is then reported Stale.
func TestProcessBlocklist_RejectedRefreshBackfillsPreFeatureFreshness(t *testing.T) {
	header := ""
	body := "only.example.com\n"
	url := serveList(t, &header, &body)

	published := time.Date(2026, 6, 23, 11, 49, 48, 0, time.UTC)
	stored := []model.BlocklistMetadata{{BlocklistID: "blp_crypto", Entries: 23728, LastModified: published}}
	m := newFreshnessMetrics()
	svc, store := newCoordService(m, nil, stored)
	src := coordSource("blp_crypto", "0 * * * *", url)
	src.StaleAfterDays = 30

	if _, err := svc.ProcessBlocklist(src); err == nil {
		t.Fatal("shrunken list was published")
	}
	if len(store.upserted) != 0 {
		t.Errorf("rejected swap upserted metadata: %+v", store.upserted)
	}
	want := model.BlocklistMetadata{BlocklistID: "blp_crypto", ContentChangedAt: published, StaleAfterDays: 30}
	if len(store.backfilled) != 1 || !reflect.DeepEqual(store.backfilled[0], want) {
		t.Fatalf("backfilled = %+v, want [%+v]", store.backfilled, want)
	}
	if got := m.contentChanged["blp_crypto"]; !got.Equal(published) {
		t.Errorf("content-changed gauge = %v, want %v", got, published)
	}
	if got := m.staleAfter["blp_crypto"]; got != 30*24*time.Hour {
		t.Errorf("stale-after gauge = %v, want 720h", got)
	}
}

// specRef: #K10 - once the fields hold the backfilled values, further failed
// refreshes do not write them again.
func TestProcessBlocklist_RejectedRefreshBackfillsOnlyOnChange(t *testing.T) {
	header := ""
	body := "# nothing here\n"
	url := serveList(t, &header, &body)

	published := time.Date(2026, 6, 23, 11, 49, 48, 0, time.UTC)
	svc, store := newCoordService(newFreshnessMetrics(), nil, []model.BlocklistMetadata{{BlocklistID: "blp_c", Entries: 100, LastModified: published}})
	src := coordSource("blp_c", "0 * * * *", url)
	src.StaleAfterDays = 30

	for i := 0; i < 2; i++ {
		if _, err := svc.ProcessBlocklist(src); err == nil {
			t.Fatal("empty list was published")
		}
	}
	if len(store.backfilled) != 1 {
		t.Fatalf("backfilled %d times, want once: %+v", len(store.backfilled), store.backfilled)
	}

	// A changed threshold in the source is written again.
	src.StaleAfterDays = 90
	if _, err := svc.ProcessBlocklist(src); err == nil {
		t.Fatal("empty list was published")
	}
	if len(store.backfilled) != 2 || store.backfilled[1].StaleAfterDays != 90 {
		t.Fatalf("threshold change not backfilled: %+v", store.backfilled)
	}
}

// specRef: #K10 - without a stored upstream date the content time is our
// last publish of the content.
func TestProcessBlocklist_RejectedRefreshBackfillsFromLastPublish(t *testing.T) {
	header := ""
	body := "# nothing here\n"
	url := serveList(t, &header, &body)

	published := time.Date(2026, 5, 2, 8, 0, 0, 0, time.UTC)
	svc, store := newCoordService(newFreshnessMetrics(), nil, []model.BlocklistMetadata{{BlocklistID: "blp_u", Entries: 100, UpdatedAt: published}})
	src := coordSource("blp_u", "0 * * * *", url)
	src.StaleAfterDays = 90

	if _, err := svc.ProcessBlocklist(src); err == nil {
		t.Fatal("empty list was published")
	}
	want := model.BlocklistMetadata{BlocklistID: "blp_u", ContentChangedAt: published, StaleAfterDays: 90}
	if len(store.backfilled) != 1 || !reflect.DeepEqual(store.backfilled[0], want) {
		t.Fatalf("backfilled = %+v, want [%+v]", store.backfilled, want)
	}
}

// specRef: #K10 - with neither date only the threshold is backfilled; the
// content time stays unknown rather than claiming now.
func TestProcessBlocklist_RejectedRefreshWithoutDateBackfillsThresholdOnly(t *testing.T) {
	header := ""
	body := "# nothing here\n"
	url := serveList(t, &header, &body)

	svc, store := newCoordService(newFreshnessMetrics(), nil, []model.BlocklistMetadata{{BlocklistID: "blp_n", Entries: 100}})
	src := coordSource("blp_n", "0 * * * *", url)
	src.StaleAfterDays = 90

	if _, err := svc.ProcessBlocklist(src); err == nil {
		t.Fatal("empty list was published")
	}
	want := model.BlocklistMetadata{BlocklistID: "blp_n", StaleAfterDays: 90}
	if len(store.backfilled) != 1 || !reflect.DeepEqual(store.backfilled[0], want) {
		t.Fatalf("backfilled = %+v, want [%+v]", store.backfilled, want)
	}
}

// specRef: #K6 #K10 - metadata that already carries a content hash is never
// backfilled: a failed refresh leaves its freshness fields as published.
func TestProcessBlocklist_RejectedRefreshKeepsPublishedFreshness(t *testing.T) {
	header := ""
	body := "# nothing here\n"
	url := serveList(t, &header, &body)

	earlier := time.Date(2026, 9, 3, 0, 0, 0, 0, time.UTC)
	stored := []model.BlocklistMetadata{{BlocklistID: "blp_p", Entries: 100, ContentHash: "h", ContentChangedAt: earlier, StaleAfterDays: 30}}
	svc, store := newCoordService(newFreshnessMetrics(), nil, stored)
	src := coordSource("blp_p", "0 * * * *", url)
	src.StaleAfterDays = 180

	if _, err := svc.ProcessBlocklist(src); err == nil {
		t.Fatal("empty list was published")
	}
	if len(store.backfilled) != 0 {
		t.Errorf("published freshness backfilled: %+v", store.backfilled)
	}
}

// specRef: #K8 - a fresh skip still exports the stored content age, so
// every instance reports the gauges, not only the one that refreshed.
func TestRefreshDue_FreshSkipExportsStoredContentTime(t *testing.T) {
	changed := time.Date(2026, 9, 3, 12, 23, 56, 0, time.UTC)
	stored := []model.BlocklistMetadata{{
		BlocklistID:      "blp_f",
		UpdatedAt:        time.Now().UTC(),
		ContentHash:      "h",
		ContentChangedAt: changed,
		StaleAfterDays:   30,
	}}
	m := newFreshnessMetrics()
	svc, _ := newCoordService(m, nil, stored)
	// A config change not yet published: the gauge follows the stored value
	// the API reads, so the alert and the app never disagree.
	src := coordSource("blp_f", "0 * * * *", "")
	src.StaleAfterDays = 180

	meta, err := svc.RefreshDue(src)
	if err != nil || meta != nil {
		t.Fatalf("expected a fresh skip, got meta=%v err=%v", meta, err)
	}
	if got := m.contentChanged["blp_f"]; !got.Equal(changed) {
		t.Errorf("content-changed gauge = %v, want %v", got, changed)
	}
	if got := m.staleAfter["blp_f"]; got != 30*24*time.Hour {
		t.Errorf("stale-after gauge = %v, want 720h", got)
	}
}

// specRef: #K8 - stored metadata from before this feature has no content
// time; the gauge is left unset rather than exported as the Unix epoch.
func TestRefreshDue_FreshSkipWithoutContentTimeLeavesGaugeUnset(t *testing.T) {
	stored := []model.BlocklistMetadata{{BlocklistID: "blp_o", UpdatedAt: time.Now().UTC()}}
	m := newFreshnessMetrics()
	svc, _ := newCoordService(m, nil, stored)

	if _, err := svc.RefreshDue(coordSource("blp_o", "0 * * * *", "")); err != nil {
		t.Fatal(err)
	}
	if _, ok := m.contentChanged["blp_o"]; ok {
		t.Error("content-changed gauge set from a zero time")
	}
}

func writeRawSource(t *testing.T, body string) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "s.json")
	if err := os.WriteFile(path, []byte(body), 0o644); err != nil {
		t.Fatal(err)
	}
	return path
}

// specRef: #A17 #K7 - stale_after_days defaults to 90 when absent or 0 and
// keeps an explicit value.
func TestNewSources_StaleAfterDays(t *testing.T) {
	path := writeRawSource(t, `[
		{"blocklist_id": "a", "name": "a", "source_url": "u", "schedule": "@hourly"},
		{"blocklist_id": "b", "name": "b", "source_url": "u", "schedule": "@hourly", "stale_after_days": 0},
		{"blocklist_id": "c", "name": "c", "source_url": "u", "schedule": "@hourly", "stale_after_days": 365}
	]`)
	sources, err := NewSources(path)
	if err != nil {
		t.Fatal(err)
	}
	want := map[string]int{"a": DefaultStaleAfterDays, "b": DefaultStaleAfterDays, "c": 365}
	for _, s := range sources {
		if s.StaleAfterDays != want[s.BlocklistID] {
			t.Errorf("%s: StaleAfterDays = %d, want %d", s.BlocklistID, s.StaleAfterDays, want[s.BlocklistID])
		}
	}
	if DefaultStaleAfterDays != 90 {
		t.Errorf("DefaultStaleAfterDays = %d, want 90", DefaultStaleAfterDays)
	}
}

// specRef: #K7 - a threshold above the cap is a broken source file too (a
// huge value would also overflow time.Duration).
func TestNewSources_StaleAfterDaysAboveCapErrors(t *testing.T) {
	path := writeRawSource(t, fmt.Sprintf(`[{"blocklist_id": "a", "name": "a", "source_url": "u", "schedule": "@hourly", "stale_after_days": %d}]`, MaxStaleAfterDays+1))
	if _, err := NewSources(path); err == nil {
		t.Fatal("stale_after_days above the cap was accepted")
	}
	path = writeRawSource(t, fmt.Sprintf(`[{"blocklist_id": "a", "name": "a", "source_url": "u", "schedule": "@hourly", "stale_after_days": %d}]`, MaxStaleAfterDays))
	if _, err := NewSources(path); err != nil {
		t.Fatalf("stale_after_days at the cap was rejected: %v", err)
	}
}

// specRef: #K7 - a negative threshold is a broken source file, rejected at
// startup like any other unreadable source.
func TestNewSources_NegativeStaleAfterDaysErrors(t *testing.T) {
	path := writeRawSource(t, `[{"blocklist_id": "a", "name": "a", "source_url": "u", "schedule": "@hourly", "stale_after_days": -1}]`)
	if _, err := NewSources(path); err == nil {
		t.Fatal("negative stale_after_days was accepted")
	}
}

// BenchmarkContentHash measures the hash at the size of the largest shipped
// list (1Hosts Xtra, about 790k domains).
func BenchmarkContentHash(b *testing.B) {
	domains := make([]string, 790_000)
	for i := range domains {
		domains[i] = fmt.Sprintf("host-%07d.example-%d.com", (i*7919)%790_000, i%97)
	}
	b.ResetTimer()
	for b.Loop() {
		contentHash(domains, nil)
	}
}
