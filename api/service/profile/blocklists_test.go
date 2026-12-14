package profile_test

import (
	"context"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/mock"
	"github.com/stretchr/testify/require"

	"github.com/ivpn/dns/api/model"
	"github.com/ivpn/dns/api/service/profile"
)

func profileWithBlocklists(ids ...string) *model.Profile {
	return &model.Profile{
		ProfileId: "p1",
		AccountId: "acct1",
		Settings:  &model.ProfileSettings{Privacy: &model.Privacy{Blocklists: ids}},
	}
}

// catalogLookup expects the single catalog query for the requested IDs.
func catalogLookup(env *importTestEnv, ids []string, found ...*model.Blocklist) {
	env.blocklistRepo.On("Get", mock.Anything,
		map[string]any{"blocklist_ids": ids}, "updated").
		Return(found, nil).Once()
}

// specRef: api-endpoint-behaviour #H2
func TestEnableBlocklists_OneCatalogQuery(t *testing.T) {
	env := newImportTestEnv(t, "secret", 100)
	env.profileRepo.On("GetProfileById", mock.Anything, "p1").Return(profileWithBlocklists("oisd_big"), nil).Once()
	catalogLookup(env, []string{"hagezi_pro", "tif", "hagezi_pro"},
		&model.Blocklist{BlocklistID: "tif"}, &model.Blocklist{BlocklistID: "hagezi_pro"})
	env.profileRepo.On("EnableBlocklists", mock.Anything, "p1", []string{"hagezi_pro", "tif"}).Return(nil).Once()
	env.cache.On("AppendBlocklistsToProfileSettings", mock.Anything, "p1", []string{"hagezi_pro", "tif"}).Return(nil).Once()

	require.NoError(t, env.svc.EnableBlocklists(context.Background(), "acct1", "p1", []string{"hagezi_pro", "tif", "hagezi_pro"}))
}

// specRef: api-endpoint-behaviour #H2
func TestEnableBlocklists_UnknownIdIsNotFound(t *testing.T) {
	env := newImportTestEnv(t, "secret", 100)
	env.profileRepo.On("GetProfileById", mock.Anything, "p1").Return(profileWithBlocklists(), nil).Once()
	catalogLookup(env, []string{"hagezi_pro", "nope"}, &model.Blocklist{BlocklistID: "hagezi_pro"})

	err := env.svc.EnableBlocklists(context.Background(), "acct1", "p1", []string{"hagezi_pro", "nope"})
	assert.ErrorIs(t, err, profile.ErrBlocklistNotFound)
}

// specRef: api-endpoint-behaviour #H2
func TestEnableBlocklists_AlreadyEnabled(t *testing.T) {
	env := newImportTestEnv(t, "secret", 100)
	env.profileRepo.On("GetProfileById", mock.Anything, "p1").Return(profileWithBlocklists("tif"), nil).Once()
	catalogLookup(env, []string{"tif"}, &model.Blocklist{BlocklistID: "tif"})

	err := env.svc.EnableBlocklists(context.Background(), "acct1", "p1", []string{"tif"})
	assert.ErrorIs(t, err, profile.ErrBlocklistAlreadyEnabled)
}

// specRef: api-endpoint-behaviour #H3
func TestDisableBlocklists_OneCatalogQuery(t *testing.T) {
	env := newImportTestEnv(t, "secret", 100)
	env.profileRepo.On("GetProfileById", mock.Anything, "p1").Return(profileWithBlocklists("tif", "oisd_big"), nil).Once()
	catalogLookup(env, []string{"tif", "oisd_big"}, &model.Blocklist{BlocklistID: "oisd_big"}, &model.Blocklist{BlocklistID: "tif"})
	env.profileRepo.On("DisableBlocklists", mock.Anything, "p1", []string{"tif", "oisd_big"}).Return(nil).Once()
	env.cache.On("RemoveBlocklistsFromProfileSettings", mock.Anything, "p1", []string{"tif", "oisd_big"}).Return(nil).Once()

	require.NoError(t, env.svc.DisableBlocklists(context.Background(), "acct1", "p1", []string{"tif", "oisd_big"}))
}

// specRef: api-endpoint-behaviour #H3
func TestDisableBlocklists_UnknownIdIsNotFound(t *testing.T) {
	env := newImportTestEnv(t, "secret", 100)
	env.profileRepo.On("GetProfileById", mock.Anything, "p1").Return(profileWithBlocklists("tif"), nil).Once()
	catalogLookup(env, []string{"nope"})

	err := env.svc.DisableBlocklists(context.Background(), "acct1", "p1", []string{"nope"})
	assert.ErrorIs(t, err, profile.ErrBlocklistNotFound)
}

// specRef: api-endpoint-behaviour #H3 -- a list removed from the catalog
// (purged source) can still be disabled on a profile that holds it.
func TestDisableBlocklists_PurgedListHeldByProfile(t *testing.T) {
	env := newImportTestEnv(t, "secret", 100)
	env.profileRepo.On("GetProfileById", mock.Anything, "p1").Return(profileWithBlocklists("tif", "retired_list"), nil).Once()
	catalogLookup(env, []string{"retired_list", "tif"}, &model.Blocklist{BlocklistID: "tif"})
	env.profileRepo.On("DisableBlocklists", mock.Anything, "p1", []string{"retired_list", "tif"}).Return(nil).Once()
	env.cache.On("RemoveBlocklistsFromProfileSettings", mock.Anything, "p1", []string{"retired_list", "tif"}).Return(nil).Once()

	require.NoError(t, env.svc.DisableBlocklists(context.Background(), "acct1", "p1", []string{"retired_list", "tif"}))
}
