package service

import (
	"encoding/json"
	"fmt"
	"os"

	"github.com/ivpn/dns/blocklists/model"
	"github.com/rs/zerolog/log"
)

const (
	// DefaultStaleAfterDays applies to sources that set no stale_after_days.
	DefaultStaleAfterDays = 90
	// MaxStaleAfterDays rejects typos long before time.Duration overflows.
	MaxStaleAfterDays = 3650
)

// NewSources reads all blocklists sources from a JSON file
func NewSources(path string) ([]model.BlocklistMetadata, error) {
	log.Debug().Str("path", path).Msg("Reading JSON blocklist source file")
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}

	sources := make([]model.BlocklistMetadata, 0)
	if err := json.Unmarshal(data, &sources); err != nil {
		return nil, err
	}
	for i := range sources {
		switch {
		case sources[i].StaleAfterDays < 0 || sources[i].StaleAfterDays > MaxStaleAfterDays:
			return nil, fmt.Errorf("blocklist %s: stale_after_days must be between 0 and %d, got %d",
				sources[i].BlocklistID, MaxStaleAfterDays, sources[i].StaleAfterDays)
		case sources[i].StaleAfterDays == 0:
			sources[i].StaleAfterDays = DefaultStaleAfterDays
		}
	}
	return sources, nil
}
