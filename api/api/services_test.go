package api

import (
	"encoding/json"
	"io"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"github.com/gofiber/fiber/v2"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/ivpn/dns/libs/servicescatalogcache"
)

// TestGetServicesCatalog_Warning covers spec row H4: the optional per-service
// `warning` is returned when set and omitted when not.
// Spec: docs/specs/api-endpoint-behaviour.md §H.
func TestGetServicesCatalog_Warning(t *testing.T) {
	specRef := "H4"
	path := filepath.Join(t.TempDir(), "catalog.yml")
	require.NoError(t, os.WriteFile(path, []byte(`services:
  - id: broad
    name: Broad
    warning: Blocks many third-party websites.
    asns: [64500]
  - id: narrow
    name: Narrow
    asns: [64501]
`), 0o600))
	loader, err := servicescatalogcache.New(path, 0)
	require.NoError(t, err)

	server := &APIServer{ServicesCatalog: loader}
	app := fiber.New()
	app.Get("/api/v1/services", server.getServicesCatalog())

	resp, err := app.Test(httptest.NewRequest("GET", "/api/v1/services", nil))
	require.NoError(t, err, specRef)
	defer resp.Body.Close()
	require.Equal(t, fiber.StatusOK, resp.StatusCode, specRef)

	raw, err := io.ReadAll(resp.Body)
	require.NoError(t, err)
	var body struct {
		Services []map[string]any `json:"services"`
	}
	require.NoError(t, json.Unmarshal(raw, &body), specRef)
	require.Len(t, body.Services, 2, specRef)

	assert.Equal(t, "Blocks many third-party websites.", body.Services[0]["warning"], specRef)
	_, hasWarning := body.Services[1]["warning"]
	assert.False(t, hasWarning, "%s: a service without a warning must not carry the key", specRef)
}
