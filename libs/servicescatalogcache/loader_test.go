package servicescatalogcache

import (
	"os"
	"path/filepath"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

const (
	catalogV1 = "services:\n  - id: a\n    name: A\n    asns: [64500]\n"
	catalogV2 = "services:\n  - id: b\n    name: B\n    asns: [64501]\n"
	// Uppercase domains fail servicescatalog.Validate.
	catalogInvalid = "services:\n  - id: a\n    name: A\n    domains: [Example.com]\n"
)

func writeCatalog(t *testing.T, path, body string) {
	t.Helper()
	require.NoError(t, os.WriteFile(path, []byte(body), 0o600))
}

// A failed hot reload keeps the last good catalog in service, and Get does not
// re-read the file while the failure lasts: only the reload ticker retries.
// specRef: proxy-filtering-behaviour.md #I9
func TestLoader_FailedReloadServesLastGood(t *testing.T) {
	path := filepath.Join(t.TempDir(), "catalog.yml")
	writeCatalog(t, path, catalogV1)
	l, err := New(path, 0)
	require.NoError(t, err)

	for name, body := range map[string]string{"invalid": catalogInvalid, "unparsable": "services: [", "missing": ""} {
		t.Run(name, func(t *testing.T) {
			if body == "" {
				require.NoError(t, os.Remove(path))
			} else {
				writeCatalog(t, path, body)
			}
			require.Error(t, l.Reload())

			cat, err := l.Get()
			require.NoError(t, err)
			_, ok := cat.FindByID("a")
			assert.True(t, ok, "last good catalog must keep serving")

			// A now-valid file is not picked up by Get alone.
			writeCatalog(t, path, catalogV2)
			cat, err = l.Get()
			require.NoError(t, err)
			_, ok = cat.FindByID("b")
			assert.False(t, ok, "Get must not reload; the ticker does")

			writeCatalog(t, path, catalogV1)
			require.NoError(t, l.Reload())
		})
	}
}

func TestLoader_ReloadPicksUpNewCatalog(t *testing.T) {
	path := filepath.Join(t.TempDir(), "catalog.yml")
	writeCatalog(t, path, catalogV1)
	l, err := New(path, 0)
	require.NoError(t, err)

	writeCatalog(t, path, catalogV2)
	require.NoError(t, l.Reload())
	cat, err := l.Get()
	require.NoError(t, err)
	_, ok := cat.FindByID("b")
	assert.True(t, ok)
}

func TestLoader_NewRejectsInvalidCatalog(t *testing.T) {
	path := filepath.Join(t.TempDir(), "catalog.yml")
	writeCatalog(t, path, catalogInvalid)
	_, err := New(path, 0)
	require.Error(t, err)
}

func TestLoader_NoCatalogLoaded(t *testing.T) {
	cat, err := (&Loader{}).Get()
	assert.Nil(t, cat)
	assert.Error(t, err)

	var nilLoader *Loader
	cat, err = nilLoader.Get()
	assert.Nil(t, cat)
	assert.NoError(t, err)
}

// Get runs twice per DNS query (domain and IP phase).
func BenchmarkLoader_Get(b *testing.B) {
	setup := func(b *testing.B, failReload bool) *Loader {
		path := filepath.Join(b.TempDir(), "catalog.yml")
		require.NoError(b, os.WriteFile(path, []byte(catalogV1), 0o600))
		l, err := New(path, 0)
		require.NoError(b, err)
		if failReload {
			require.NoError(b, os.WriteFile(path, []byte(catalogInvalid), 0o600))
			require.Error(b, l.Reload())
		}
		return l
	}
	for _, tc := range []struct {
		name string
		fail bool
	}{{"healthy", false}, {"after_failed_reload", true}} {
		b.Run(tc.name, func(b *testing.B) {
			l := setup(b, tc.fail)
			b.ReportAllocs()
			b.ResetTimer()
			for i := 0; i < b.N; i++ {
				_, _ = l.Get()
			}
		})
	}
}
