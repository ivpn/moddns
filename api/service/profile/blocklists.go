package profile

import (
	"context"
	"slices"
)

func (p *ProfileService) EnableBlocklists(ctx context.Context, accountId, profileId string, blocklistIds []string) error {
	// Validate profile ownership
	profile, err := p.validateProfileIdAffiliation(ctx, accountId, profileId)
	if err != nil {
		return err
	}

	if len(blocklistIds) == 0 {
		return ErrInvalidBlocklistValue
	}

	blocklists, missing, err := p.BlocklistService.Resolve(ctx, blocklistIds)
	if err != nil {
		return err
	}
	if len(missing) > 0 {
		return ErrBlocklistNotFound
	}
	ids := make([]string, 0, len(blocklists))
	for _, b := range blocklists {
		if slices.Contains(profile.Settings.Privacy.Blocklists, b.BlocklistID) {
			return ErrBlocklistAlreadyEnabled
		}
		ids = append(ids, b.BlocklistID)
	}

	// Enable blocklists atomically in repository
	if err := p.ProfileRepository.EnableBlocklists(ctx, profileId, ids); err != nil {
		return err
	}

	if err = p.Cache.AppendBlocklistsToProfileSettings(ctx, profileId, ids...); err != nil {
		return err
	}

	return nil
}

func (p *ProfileService) DisableBlocklists(ctx context.Context, accountId, profileId string, blocklistIds []string) error {
	// Validate profile ownership
	profile, err := p.validateProfileIdAffiliation(ctx, accountId, profileId)
	if err != nil {
		return err
	}

	if len(blocklistIds) == 0 {
		return ErrInvalidBlocklistValue
	}

	blocklists, missing, err := p.BlocklistService.Resolve(ctx, blocklistIds)
	if err != nil {
		return err
	}
	// A list removed from the catalog stays in the profiles that held it;
	// those IDs can still be disabled.
	ids := make([]string, 0, len(blocklists)+len(missing))
	for _, id := range missing {
		if !slices.Contains(profile.Settings.Privacy.Blocklists, id) {
			return ErrBlocklistNotFound
		}
		ids = append(ids, id)
	}
	for _, b := range blocklists {
		ids = append(ids, b.BlocklistID)
	}

	// Disable blocklists atomically in repository
	if err := p.ProfileRepository.DisableBlocklists(ctx, profileId, ids); err != nil {
		return err
	}

	if err = p.Cache.RemoveBlocklistsFromProfileSettings(ctx, profileId, ids...); err != nil {
		return err
	}

	return nil
}
