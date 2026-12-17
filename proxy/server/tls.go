package server

import (
	"crypto/tls"
	"fmt"
	"os"
)

// newTLSConfig returns a TLS config that includes one or more certificates.
// certPaths and keyPaths are parallel slices; each pair is loaded so that
// Go's crypto/tls can auto-select the matching certificate by SNI.
func newTLSConfig(certPaths, keyPaths []string) (*tls.Config, error) {
	if len(certPaths) == 0 {
		return nil, fmt.Errorf("no TLS certificate paths provided")
	}
	if len(certPaths) != len(keyPaths) {
		return nil, fmt.Errorf("TLS_CERT_PATH has %d entries but TLS_KEY_PATH has %d; they must match", len(certPaths), len(keyPaths))
	}

	certs := make([]tls.Certificate, 0, len(certPaths))
	for i := range certPaths {
		cert, err := loadX509KeyPair(certPaths[i], keyPaths[i])
		if err != nil {
			return nil, fmt.Errorf("could not load TLS cert pair %d (%s): %s", i, certPaths[i], err)
		}
		certs = append(certs, cert)
	}

	return &tls.Config{
		Certificates: certs,
		// RFC 9325 §3.1.1: TLS 1.2 is the minimum, TLS 1.0 and 1.1 must not be negotiated.
		MinVersion: tls.VersionTLS12,
	}, nil
}

// loadX509KeyPair reads and parses a public/private key pair from a pair of
// files.  The files must contain PEM encoded data.  The certificate file may
// contain intermediate certificates following the leaf certificate to form a
// certificate chain.  On successful return, Certificate.Leaf will be nil
// because the parsed form of the certificate is not retained.
func loadX509KeyPair(certFile, keyFile string) (crt tls.Certificate, err error) {
	// #nosec G304 -- Trust the file path that is given in the configuration.
	certPEMBlock, err := os.ReadFile(certFile)
	if err != nil {
		return tls.Certificate{}, err
	}

	// #nosec G304 -- Trust the file path that is given in the configuration.
	keyPEMBlock, err := os.ReadFile(keyFile)
	if err != nil {
		return tls.Certificate{}, err
	}

	return tls.X509KeyPair(certPEMBlock, keyPEMBlock)
}
