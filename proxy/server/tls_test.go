package server

import (
	"crypto/tls"
	"net"
	"testing"
	"time"

	"github.com/AdguardTeam/dnsproxy/proxy"
	"github.com/ivpn/dns/proxy/config"
	"github.com/ivpn/dns/proxy/internal/dnssec"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// specRef: proxy-request-admission-behaviour.md #Q19
func TestNewProxyConfig_TLSVersions(t *testing.T) {
	s := &Server{
		Upstreams: map[string]*proxy.CustomUpstreamConfig{},
		edeStore:  &dnssec.EDEStore{},
	}
	conf, err := s.newProxyConfig(newTestServerConfig(t, &config.DoHConfig{}))
	require.NoError(t, err)
	assert.Equal(t, uint16(tls.VersionTLS12), conf.TLSConfig.MinVersion)

	tests := []struct {
		name    string
		version uint16
		ok      bool
	}{
		{name: "TLS 1.0", version: tls.VersionTLS10},
		{name: "TLS 1.1", version: tls.VersionTLS11},
		{name: "TLS 1.2", version: tls.VersionTLS12, ok: true},
		{name: "TLS 1.3", version: tls.VersionTLS13, ok: true},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			clientConn, serverConn := net.Pipe()
			defer clientConn.Close()
			defer serverConn.Close()
			deadline := time.Now().Add(5 * time.Second)
			require.NoError(t, clientConn.SetDeadline(deadline))
			require.NoError(t, serverConn.SetDeadline(deadline))

			serverErr := make(chan error, 1)
			go func() { serverErr <- tls.Server(serverConn, conf.TLSConfig).Handshake() }()

			client := tls.Client(clientConn, &tls.Config{
				InsecureSkipVerify: true, // #nosec G402 -- self-signed test certificate
				MinVersion:         tt.version,
				MaxVersion:         tt.version,
			})
			err := client.Handshake()

			if !tt.ok {
				require.ErrorContains(t, err, "protocol version not supported")
				require.ErrorContains(t, <-serverErr, "unsupported versions")
				return
			}
			require.NoError(t, err)
			require.NoError(t, <-serverErr)
			assert.Equal(t, tt.version, client.ConnectionState().Version)
		})
	}
}
