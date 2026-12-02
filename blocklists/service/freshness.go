package service

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"slices"
	"time"

	"github.com/ivpn/dns/blocklists/model"
)

// contentHash returns a hex SHA-256 over the sorted, de-duplicated domain and
// exception sets, so upstream line order, duplicates, comments and header
// dates never count as a content change.
func contentHash(domains, exceptions []string) string {
	h := sha256.New()
	for _, set := range [][]string{domains, exceptions} {
		sorted := slices.Clone(set)
		slices.Sort(sorted)
		for _, d := range slices.Compact(sorted) {
			h.Write([]byte(d))
			h.Write([]byte{'\n'})
		}
		// Separator: a domain moving between the two sets changes the hash.
		h.Write([]byte{0})
	}
	return hex.EncodeToString(h.Sum(nil))
}

// nextContentChange decides the content-changed time of a publish. On the
// first observation (no stored hash) it seeds from the upstream header date,
// so a list that was already frozen before deploy is not reported as fresh.
func nextContentChange(prev *model.BlocklistMetadata, hash string, headerDate, now time.Time) time.Time {
	if prev != nil && prev.ContentHash != "" {
		if prev.ContentHash == hash && !prev.ContentChangedAt.IsZero() {
			return prev.ContentChangedAt
		}
		return now
	}
	if headerDate.IsZero() || headerDate.After(now) {
		return now
	}
	return headerDate.UTC()
}

// singleOrNil returns the stored metadata of a source, or nil when there is
// none (processBlocklist has already rejected more than one).
func singleOrNil(existing []model.BlocklistMetadata) *model.BlocklistMetadata {
	if len(existing) == 1 {
		return &existing[0]
	}
	return nil
}

// exportContentAge publishes the content-age gauges from metadata. A zero
// content time (metadata from before this field existed) is skipped rather
// than exported as the Unix epoch.
func (s *Service) exportContentAge(meta model.BlocklistMetadata) {
	if meta.StaleAfterDays > 0 {
		s.Metrics.SetStaleAfter(meta.BlocklistID, time.Duration(meta.StaleAfterDays)*24*time.Hour)
	}
	if !meta.ContentChangedAt.IsZero() {
		s.Metrics.SetContentChanged(meta.BlocklistID, meta.ContentChangedAt)
	}
}

// exportStoredContentAge exports the gauges from the stored metadata, so a
// source whose refreshes keep failing still has series after a restart.
func (s *Service) exportStoredContentAge(blocklistID string) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	stored, err := s.Store.GetMetadata(ctx, map[string]any{"blocklist_id": blocklistID})
	if err != nil || len(stored) != 1 {
		return
	}
	s.exportContentAge(stored[0])
}
