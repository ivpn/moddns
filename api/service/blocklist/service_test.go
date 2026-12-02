package blocklist_test

import (
	"context"
	"testing"
	"time"

	"github.com/ivpn/dns/api/mocks"
	"github.com/ivpn/dns/api/model"
	"github.com/ivpn/dns/api/service/blocklist"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// tableRef: api-endpoint-behaviour #H7, blocklists-processing-behaviour #K9 -
// stale is derived on every read, not stored, so it clears by itself after
// the next content change.
func TestGetBlocklist_DerivesStale(t *testing.T) {
	old := time.Now().Add(-100 * 24 * time.Hour)
	recent := time.Now().Add(-time.Hour)
	repo := mocks.NewBlocklistRepository(t)
	repo.EXPECT().Get(context.Background(), map[string]any{}, "updated").Return([]*model.Blocklist{
		{BlocklistID: "frozen", ContentChangedAt: &old, StaleAfterDays: 30},
		{BlocklistID: "fresh", ContentChangedAt: &recent, StaleAfterDays: 30},
		{BlocklistID: "unknown", StaleAfterDays: 30},
	}, nil)

	got, err := blocklist.NewBlocklistService(repo, nil).GetBlocklist(context.Background(), map[string]any{}, "")
	require.NoError(t, err)
	stale := map[string]bool{}
	for _, b := range got {
		stale[b.BlocklistID] = b.Stale
	}
	assert.Equal(t, map[string]bool{"frozen": true, "fresh": false, "unknown": false}, stale)
}
