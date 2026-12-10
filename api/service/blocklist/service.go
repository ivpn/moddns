package blocklist

import (
	"context"
	"time"

	"github.com/ivpn/dns/api/cache"
	"github.com/ivpn/dns/api/db/repository"
	"github.com/ivpn/dns/api/model"
)

type BlocklistService struct {
	BlocklistRepository repository.BlocklistRepository
	Cache               cache.Cache
}

const defaultBlocklistSort = "updated"

// NewBlocklistService creates a new blocklist service
func NewBlocklistService(db repository.BlocklistRepository, cache cache.Cache) *BlocklistService {
	return &BlocklistService{
		BlocklistRepository: db,
		Cache:               cache,
	}
}

// Get returns blocklists based on filtering criteria
func (p *BlocklistService) GetBlocklist(ctx context.Context, filter map[string]any, sortBy string) ([]*model.Blocklist, error) {
	if sortBy == "" {
		sortBy = defaultBlocklistSort
	}

	blocklists, err := p.BlocklistRepository.Get(ctx, filter, sortBy)
	if err != nil {
		return nil, err
	}
	now := time.Now()
	for _, b := range blocklists {
		b.Stale = b.IsStale(now)
	}
	return blocklists, nil
}

// Resolve looks up blocklist IDs in one query. It returns the matching catalog
// entries in request order, each once, and the requested IDs that match no
// entry, each once.
func (p *BlocklistService) Resolve(ctx context.Context, ids []string) (found []*model.Blocklist, missing []string, err error) {
	if len(ids) == 0 {
		return nil, nil, nil
	}
	catalog, err := p.GetBlocklist(ctx, map[string]any{"blocklist_ids": ids}, "")
	if err != nil {
		return nil, nil, err
	}
	byID := make(map[string]*model.Blocklist, len(catalog))
	for _, b := range catalog {
		byID[b.BlocklistID] = b
	}
	seen := make(map[string]struct{}, len(ids))
	for _, id := range ids {
		if _, dup := seen[id]; dup {
			continue
		}
		seen[id] = struct{}{}
		if b, ok := byID[id]; ok {
			found = append(found, b)
		} else {
			missing = append(missing, id)
		}
	}
	return found, missing, nil
}
