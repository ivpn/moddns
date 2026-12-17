package api

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"net/http/httptest"
	"sort"
	"strconv"
	"testing"
	"time"

	"github.com/gofiber/fiber/v2"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/testcontainers/testcontainers-go"
	"github.com/testcontainers/testcontainers-go/wait"
	"go.mongodb.org/mongo-driver/mongo"
	"go.mongodb.org/mongo-driver/mongo/options"

	"github.com/ivpn/dns/api/config"
	"github.com/ivpn/dns/api/internal/announcements"
	"github.com/ivpn/dns/api/internal/validator"
	"github.com/ivpn/dns/api/mocks"
	"github.com/ivpn/dns/api/service"
	"github.com/ivpn/dns/libs/urlshort"
)

func sortedQuietPaths() []string {
	paths := make([]string, 0, len(accessLogQuietPaths))
	for p := range accessLogQuietPaths {
		paths = append(paths, p)
	}
	sort.Strings(paths)
	return paths
}

func assertAccessLogged(t *testing.T, out *bytes.Buffer, status int, logged bool, specRef string) {
	t.Helper()
	if logged {
		assert.Contains(t, out.String(), "| "+strconv.Itoa(status)+" |", "specRef: %s", specRef)
	} else {
		assert.Empty(t, out.String(), "specRef: %s", specRef)
	}
}

// TestAccessLog_Rule covers the skip rule for every quiet path, so a path added
// to accessLogQuietPaths is tested without editing this test.
func TestAccessLog_Rule(t *testing.T) {
	statusRoute := func(c *fiber.Ctx) error {
		status, err := strconv.Atoi(c.Query("status", "200"))
		if err != nil {
			return err
		}
		switch c.Query("via") {
		case "fiber-error":
			return fiber.NewError(status, "test")
		case "plain-error":
			return errors.New("test")
		}
		return c.SendStatus(status)
	}

	cases := []struct {
		status  int
		logged  bool
		specRef string
	}{
		{fiber.StatusOK, false, "logging-behaviour.md E1"},
		{fiber.StatusNoContent, false, "logging-behaviour.md E1"},
		{fiber.StatusNotModified, true, "logging-behaviour.md E2"},
		{fiber.StatusBadRequest, true, "logging-behaviour.md E2"},
		{fiber.StatusTooManyRequests, true, "logging-behaviour.md E2"},
		{fiber.StatusInternalServerError, true, "logging-behaviour.md E2"},
		{fiber.StatusServiceUnavailable, true, "logging-behaviour.md E2"},
	}

	for _, path := range sortedQuietPaths() {
		for _, tc := range cases {
			t.Run(fmt.Sprintf("%s %d", path, tc.status), func(t *testing.T) {
				var out bytes.Buffer
				app := fiber.New()
				app.Use(newAccessLogger(&out))
				app.Get(path, statusRoute)

				resp, err := app.Test(httptest.NewRequest(fiber.MethodGet, path+"?status="+strconv.Itoa(tc.status), nil))
				require.NoError(t, err)
				require.Equal(t, tc.status, resp.StatusCode)
				assertAccessLogged(t, &out, tc.status, tc.logged, tc.specRef)
			})
		}

		// The handler returns an error and Fiber's ErrorHandler sets the status
		// after the handler, inside the logger's chain.
		returned := []struct {
			via    string
			status int
		}{
			{"fiber-error", fiber.StatusBadRequest},
			{"fiber-error", fiber.StatusTooManyRequests},
			{"fiber-error", fiber.StatusInternalServerError},
			{"fiber-error", fiber.StatusServiceUnavailable},
			{"plain-error", fiber.StatusInternalServerError},
		}
		for _, tc := range returned {
			t.Run(fmt.Sprintf("%s %s %d", path, tc.via, tc.status), func(t *testing.T) {
				var out bytes.Buffer
				app := fiber.New()
				app.Use(newAccessLogger(&out))
				app.Get(path, statusRoute)

				target := fmt.Sprintf("%s?status=%d&via=%s", path, tc.status, tc.via)
				resp, err := app.Test(httptest.NewRequest(fiber.MethodGet, target, nil))
				require.NoError(t, err)
				require.Equal(t, tc.status, resp.StatusCode)
				assertAccessLogged(t, &out, tc.status, true, "logging-behaviour.md E2")
			})
		}

		t.Run(path+"/extra 200", func(t *testing.T) {
			var out bytes.Buffer
			app := fiber.New()
			app.Use(newAccessLogger(&out))
			app.Get(path+"/extra", statusRoute)

			resp, err := app.Test(httptest.NewRequest(fiber.MethodGet, path+"/extra", nil))
			require.NoError(t, err)
			require.Equal(t, fiber.StatusOK, resp.StatusCode)
			assertAccessLogged(t, &out, fiber.StatusOK, true, "logging-behaviour.md E3")
		})
	}
}

// TestAccessLog_ProductionServer runs the production server (routes, middleware
// order, readiness probe) to check every quiet path is a real endpoint that
// succeeds on a healthy server, and that failures on it are still logged.
func TestAccessLog_ProductionServer(t *testing.T) {
	healthy := startReadinessMongo(t)
	unreachable := unreachableMongo(t)

	newServer := func(t *testing.T, client *mongo.Client) (*APIServer, *bytes.Buffer) {
		t.Helper()
		var out bytes.Buffer
		prev := accessLogOutput
		accessLogOutput = &out
		t.Cleanup(func() { accessLogOutput = prev })

		db := mocks.NewDb(t)
		db.On("GetClient").Return(client).Maybe()
		v, err := validator.NewAPIValidator()
		require.NoError(t, err)
		ann, err := announcements.New("", 0)
		require.NoError(t, err)
		cfg := &config.Config{
			API:    &config.APIConfig{ApiAllowOrigin: "http://localhost:3000", ApiAllowIP: "*"},
			Server: &config.ServerConfig{Name: "modDNS Test", FQDN: "test.local"},
		}
		srv, err := NewServer(cfg, service.Service{Store: db}, db, mocks.NewCachecache(t),
			mocks.NewGeneratoridgen(t), v, mocks.NewMaileremail(t), urlshort.NewURLShortener(), nil, ann)
		require.NoError(t, err)
		srv.RegisterRoutes()
		return srv, &out
	}

	request := func(t *testing.T, srv *APIServer, path string) int {
		t.Helper()
		req := httptest.NewRequest(fiber.MethodGet, path, nil)
		req.Header.Set(fiber.HeaderAccept, fiber.MIMEApplicationJSON)
		resp, err := srv.App.Test(req, 5000)
		require.NoError(t, err)
		return resp.StatusCode
	}

	for _, path := range sortedQuietPaths() {
		t.Run("healthy "+path, func(t *testing.T) {
			srv, out := newServer(t, healthy)
			assert.Equal(t, fiber.StatusOK, request(t, srv, path))
			assertAccessLogged(t, out, fiber.StatusOK, false, "logging-behaviour.md E1")
		})
	}

	t.Run("readiness fails without the database", func(t *testing.T) {
		srv, out := newServer(t, unreachable)
		assert.Equal(t, fiber.StatusServiceUnavailable, request(t, srv, "/health/ready"))
		assertAccessLogged(t, out, fiber.StatusServiceUnavailable, true, "logging-behaviour.md E2")
	})

	t.Run("other route is logged", func(t *testing.T) {
		srv, out := newServer(t, healthy)
		assert.Equal(t, fiber.StatusUnauthorized, request(t, srv, "/api/v1/accounts/current"))
		assertAccessLogged(t, out, fiber.StatusUnauthorized, true, "logging-behaviour.md E3")
	})
}

func startReadinessMongo(t *testing.T) *mongo.Client {
	t.Helper()
	ctx := context.Background()
	container, err := testcontainers.GenericContainer(ctx, testcontainers.GenericContainerRequest{
		ContainerRequest: testcontainers.ContainerRequest{
			Image:        "mongo:8.0.9",
			ExposedPorts: []string{"27017/tcp"},
			WaitingFor:   wait.ForListeningPort("27017/tcp").WithStartupTimeout(60 * time.Second),
		},
		Started: true,
	})
	require.NoError(t, err)
	t.Cleanup(func() { _ = container.Terminate(context.Background()) })

	endpoint, err := container.PortEndpoint(ctx, "27017/tcp", "mongodb")
	require.NoError(t, err)
	client, err := mongo.Connect(ctx, options.Client().ApplyURI(endpoint))
	require.NoError(t, err)
	t.Cleanup(func() { _ = client.Disconnect(context.Background()) })
	return client
}

func unreachableMongo(t *testing.T) *mongo.Client {
	t.Helper()
	client, err := mongo.Connect(context.Background(), options.Client().
		ApplyURI("mongodb://127.0.0.1:1").SetServerSelectionTimeout(200*time.Millisecond))
	require.NoError(t, err)
	t.Cleanup(func() { _ = client.Disconnect(context.Background()) })
	return client
}
