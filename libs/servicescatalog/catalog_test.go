package servicescatalog

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// The warning cases enforce the per-service `warning` rules of spec row H4
// (docs/specs/api-endpoint-behaviour.md). specRef: H4
func TestValidate_DomainRules(t *testing.T) {
	tests := []struct {
		name    string
		cat     *Catalog
		wantErr string
	}{
		{
			name: "valid catalog with domains",
			cat: &Catalog{Services: []Service{
				{ID: "a", Name: "A", Domains: []string{"example.com", "foo.com"}},
				{ID: "b", Name: "B", Domains: []string{"bar.com"}},
			}},
		},
		{
			name: "uppercase domain rejected",
			cat: &Catalog{Services: []Service{
				{ID: "a", Name: "A", Domains: []string{"Example.com"}},
			}},
			wantErr: "must be lowercase",
		},
		{
			name: "trailing dot rejected",
			cat: &Catalog{Services: []Service{
				{ID: "a", Name: "A", Domains: []string{"example.com."}},
			}},
			wantErr: "trailing dot",
		},
		{
			name: "duplicate domain across services rejected",
			cat: &Catalog{Services: []Service{
				{ID: "a", Name: "A", Domains: []string{"example.com"}},
				{ID: "b", Name: "B", Domains: []string{"example.com"}},
			}},
			wantErr: "already used by",
		},
		{
			name: "no domains is valid",
			cat: &Catalog{Services: []Service{
				{ID: "a", Name: "A", ASNs: []uint{1}},
			}},
		},
		{
			name: "alias is valid and does not need its own domains",
			cat: &Catalog{Services: []Service{
				{ID: "tiktok", Name: "TikTok", Domains: []string{"tiktok.com"}, Aliases: []string{"tiktok2"}},
			}},
		},
		{
			name: "alias duplicating another service id rejected",
			cat: &Catalog{Services: []Service{
				{ID: "a", Name: "A"},
				{ID: "b", Name: "B", Aliases: []string{"a"}},
			}},
			wantErr: "duplicates an existing service id or alias",
		},
		{
			name: "service id duplicating an earlier alias rejected",
			cat: &Catalog{Services: []Service{
				{ID: "a", Name: "A", Aliases: []string{"legacy"}},
				{ID: "legacy", Name: "Legacy"},
			}},
			wantErr: "duplicate service id",
		},
		{
			name: "empty alias rejected",
			cat: &Catalog{Services: []Service{
				{ID: "a", Name: "A", Aliases: []string{""}},
			}},
			wantErr: "alias must not be empty",
		},
		{
			name: "warning is optional plain text",
			cat: &Catalog{Services: []Service{
				{ID: "a", Name: "A", Warning: "Blocks a large part of the web - many sites stop loading."},
			}},
		},
		{
			name: "warning at the length limit accepted",
			cat: &Catalog{Services: []Service{
				{ID: "a", Name: "A", Warning: strings.Repeat("é", MaxWarningLength)},
			}},
		},
		{
			name: "warning over the length limit rejected",
			cat: &Catalog{Services: []Service{
				{ID: "a", Name: "A", Warning: strings.Repeat("a", MaxWarningLength+1)},
			}},
			wantErr: "warning must be at most",
		},
		{
			name: "warning with a newline rejected",
			cat: &Catalog{Services: []Service{
				{ID: "a", Name: "A", Warning: "line one\nline two"},
			}},
			wantErr: "warning must contain only visible text and spaces",
		},
		{
			name: "warning with a bidi override rejected",
			cat: &Catalog{Services: []Service{
				{ID: "a", Name: "A", Warning: "safe \u202etxet"},
			}},
			wantErr: "warning must contain only visible text and spaces",
		},
		{
			name: "warning with a zero-width space rejected",
			cat: &Catalog{Services: []Service{
				{ID: "a", Name: "A", Warning: "zero\u200bwidth"},
			}},
			wantErr: "warning must contain only visible text and spaces",
		},
		{
			name: "warning with a line separator rejected",
			cat: &Catalog{Services: []Service{
				{ID: "a", Name: "A", Warning: "line\u2028break"},
			}},
			wantErr: "warning must contain only visible text and spaces",
		},
		{
			name: "warning with a private-use character rejected",
			cat: &Catalog{Services: []Service{
				{ID: "a", Name: "A", Warning: "icon \ue000"},
			}},
			wantErr: "warning must contain only visible text and spaces",
		},
		{
			name: "warning with an unassigned code point rejected",
			cat: &Catalog{Services: []Service{
				{ID: "a", Name: "A", Warning: "odd \U000E0FFF"},
			}},
			wantErr: "warning must contain only visible text and spaces",
		},
		{
			name: "invalid UTF-8 reported before whitespace",
			cat: &Catalog{Services: []Service{
				{ID: "a", Name: "A", Warning: " \xff"},
			}},
			wantErr: "warning must be valid UTF-8",
		},
		{
			name: "warning with punctuation, digits and accents accepted",
			cat: &Catalog{Services: []Service{
				{ID: "a", Name: "A", Warning: "Blocks Cloudflare's network (AS13335) - café, 20% of sites!"},
			}},
		},
		{
			name: "warning with surrounding whitespace rejected",
			cat: &Catalog{Services: []Service{
				{ID: "a", Name: "A", Warning: " padded "},
			}},
			wantErr: "warning must not have leading or trailing whitespace",
		},
		{
			name: "whitespace-only warning rejected",
			cat: &Catalog{Services: []Service{
				{ID: "a", Name: "A", Warning: "   "},
			}},
			wantErr: "warning must not have leading or trailing whitespace",
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			err := Validate(tt.cat)
			if tt.wantErr == "" {
				require.NoError(t, err)
			} else {
				require.Error(t, err)
				assert.Contains(t, err.Error(), tt.wantErr)
			}
		})
	}
}

func TestDomainMapForServiceIDs(t *testing.T) {
	cat := &Catalog{Services: []Service{
		{ID: "ms", Name: "Microsoft", Domains: []string{"microsoft.com", "office.com"}},
		{ID: "apple", Name: "Apple", Domains: []string{"apple.com"}},
		{ID: "google", Name: "Google"},
	}}

	m := cat.DomainMapForServiceIDs([]string{"ms", "apple"})
	assert.Equal(t, "ms", m["microsoft.com"])
	assert.Equal(t, "ms", m["office.com"])
	assert.Equal(t, "apple", m["apple.com"])
	assert.Len(t, m, 3)

	m = cat.DomainMapForServiceIDs([]string{"google"})
	assert.Empty(t, m)

	m = cat.DomainMapForServiceIDs([]string{"unknown"})
	assert.Empty(t, m)
}

func TestFindByID_Aliases(t *testing.T) {
	cat := &Catalog{Services: []Service{
		{ID: "tiktok", Name: "TikTok", Domains: []string{"tiktok.com", "tiktokcdn.com"}, Aliases: []string{"tiktok2"}},
	}}

	// Canonical ID resolves.
	svc, ok := cat.FindByID("tiktok")
	require.True(t, ok)
	assert.Equal(t, "tiktok", svc.ID)

	// Alias resolves to the same service (the migration window: profiles still
	// referencing the old ID keep blocking).
	svc, ok = cat.FindByID("tiktok2")
	require.True(t, ok)
	assert.Equal(t, "tiktok", svc.ID)

	// Both the canonical ID and the alias yield the service's domains, so
	// domain-phase blocking never fails open during the rename.
	assert.Equal(t, "tiktok", cat.DomainMapForServiceIDs([]string{"tiktok2"})["tiktok.com"])
	assert.Equal(t, "tiktok", cat.DomainMapForServiceIDs([]string{"tiktok"})["tiktok.com"])

	_, ok = cat.FindByID("nope")
	assert.False(t, ok)
}

// TestFindByID_ConcurrentFirstLookup exercises the lazy sync.Once index build
// under concurrent first-lookups, mirroring how the proxy reads a freshly
// loaded catalog from many goroutines. Run with -race to catch a data race in
// the index construction.
func TestFindByID_ConcurrentFirstLookup(t *testing.T) {
	cat := &Catalog{Services: []Service{
		{ID: "tiktok", Name: "TikTok", Domains: []string{"tiktok.com"}, Aliases: []string{"tiktok2"}},
		{ID: "netflix", Name: "Netflix", Domains: []string{"netflix.com"}},
	}}

	var wg sync.WaitGroup
	for g := 0; g < 64; g++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			svc, ok := cat.FindByID("tiktok2")
			assert.True(t, ok)
			assert.Equal(t, "tiktok", svc.ID)
			_, ok = cat.FindByID("missing")
			assert.False(t, ok)
		}()
	}
	wg.Wait()
}

// buildBenchCatalog builds a catalog roughly the size of the production one.
func buildBenchCatalog() *Catalog {
	svcs := make([]Service, 0, 16)
	for i := 0; i < 16; i++ {
		svcs = append(svcs, Service{
			ID:      fmt.Sprintf("svc%d", i),
			Name:    fmt.Sprintf("Service %d", i),
			Domains: []string{fmt.Sprintf("svc%d.com", i)},
		})
	}
	// Alias on the last service, matching the transitional rename shape.
	svcs[len(svcs)-1].Aliases = []string{"svc-legacy"}
	return &Catalog{Services: svcs}
}

func BenchmarkFindByID(b *testing.B) {
	cat := buildBenchCatalog()
	// Warm the index so we measure steady-state lookups, not the one-time build.
	cat.FindByID("svc0")

	b.Run("hit_first", func(b *testing.B) {
		b.ReportAllocs()
		for i := 0; i < b.N; i++ {
			_, _ = cat.FindByID("svc0")
		}
	})
	b.Run("hit_last", func(b *testing.B) {
		b.ReportAllocs()
		for i := 0; i < b.N; i++ {
			_, _ = cat.FindByID("svc15")
		}
	})
	b.Run("hit_alias", func(b *testing.B) {
		b.ReportAllocs()
		for i := 0; i < b.N; i++ {
			_, _ = cat.FindByID("svc-legacy")
		}
	})
	b.Run("miss", func(b *testing.B) {
		b.ReportAllocs()
		for i := 0; i < b.N; i++ {
			_, _ = cat.FindByID("nope")
		}
	})
}

func TestService_WarningJSON(t *testing.T) {
	with, err := json.Marshal(Service{ID: "a", Name: "A", Warning: "Heads up."})
	require.NoError(t, err)
	assert.Contains(t, string(with), `"warning":"Heads up."`)

	without, err := json.Marshal(Service{ID: "a", Name: "A"})
	require.NoError(t, err)
	assert.NotContains(t, string(without), "warning")
}

// The catalog files shipped with the repo must load. The backend E2E copy is a
// subset of the dev copy: every service it lists must match the dev entry,
// except for test-only aliases.
func TestShippedCatalogs(t *testing.T) {
	root := filepath.Join("..", "..")
	dev, err := LoadFromFile(filepath.Join(root, "dev", "bootstrap", "services", "catalog.yml"))
	require.NoError(t, err)
	e2e, err := LoadFromFile(filepath.Join(root, "tests", "bootstrap", "services", "catalog.yml"))
	require.NoError(t, err)
	for _, got := range e2e.Services {
		want, ok := dev.FindByID(got.ID)
		require.True(t, ok, "E2E catalog service %q is missing from the dev catalog", got.ID)
		got.Aliases, want.Aliases = nil, nil
		assert.Equal(t, want, got, "E2E catalog service %q differs from the dev catalog", got.ID)
	}
}

func TestShippedCatalogs_Cloudflare(t *testing.T) {
	cat, err := LoadFromFile(filepath.Join("..", "..", "dev", "bootstrap", "services", "catalog.yml"))
	require.NoError(t, err)
	svc, ok := cat.FindByID("cloudflare")
	require.True(t, ok, "cloudflare service missing from the catalog")
	assert.Contains(t, svc.ASNs, uint(13335))
	assert.NotEmpty(t, svc.Warning)
	for _, d := range []string{"cloudflare.com", "cloudflare-dns.com", "one.one.one.one", "workers.dev", "pages.dev", "trycloudflare.com"} {
		assert.Contains(t, svc.Domains, d)
	}
}

// Block scalars keep a trailing newline; loading trims the warning rather than
// rejecting the catalog. specRef: H4
func TestLoadFromFile_TrimsWarning(t *testing.T) {
	path := filepath.Join(t.TempDir(), "catalog.yml")
	body := "services:\n  - id: a\n    name: A\n    warning: |\n      Blocks many websites.\n  - id: b\n    name: B\n    warning: \"  padded  \"\n"
	require.NoError(t, os.WriteFile(path, []byte(body), 0o600))

	cat, err := LoadFromFile(path)
	require.NoError(t, err)
	a, _ := cat.FindByID("a")
	b, _ := cat.FindByID("b")
	assert.Equal(t, "Blocks many websites.", a.Warning)
	assert.Equal(t, "padded", b.Warning)
}
