package extractor

import (
	"fmt"
	"strings"
	"time"

	"github.com/rs/zerolog/log"
)

const (
	TypeAdguard     = "adguard"
	TypeDomains     = "domains"
	TypeHagezi      = "hagezi"
	TypeOISD        = "oisd"
	TypeStevenBlack = "steven_black"
)

// ConversionStats counts the input rules Convert dropped, by reason. Formats
// without unsupported syntax (plain domain lists, hosts files) report the zero
// value; only the AdGuard extractor currently distinguishes reasons.
type ConversionStats struct {
	SkippedExceptions int // @@ exception rules
	SkippedBadfilter  int // $badfilter rules plus the block targets they disabled
	SkippedModifiers  int // rules carrying a modifier outside the supported set
	SkippedWildcards  int // patterns containing '*'
	SkippedPrefixes   int // '|host.' hostname-prefix patterns
	SkippedInvalid    int // remaining rules failing domain validation
}

// ConversionResult carries the non-domain outputs of Convert.
type ConversionResult struct {
	// Exceptions are the domains the list's own @@ rules unblock (its
	// built-in allowlist); published as a companion set the proxy consults
	// before blocking a match from the same list. Empty for formats without
	// exception syntax.
	Exceptions []string
	Stats      ConversionStats
}

type Extractor interface {
	ExtractMetadata(blocklistBytes []byte) (time.Time, string, int, error)
	ProcessLine(line string) (string, error)
	Convert(blocklistBytes []byte) ([]byte, ConversionResult, error)
}

// NewExtractor creates a new Extractor instance based on the blocklist ID
func NewExtractor(blocklistID string) (Extractor, error) {
	switch {
	case strings.HasPrefix(blocklistID, "hagezi"):
		return NewHageziExtractor(), nil
	case strings.HasPrefix(blocklistID, "oisd"):
		return NewOISDExtractor(), nil
	case strings.HasPrefix(blocklistID, "adguard"):
		return NewAdguardExtractor(), nil
	case strings.HasPrefix(blocklistID, "steven_black"):
		return NewStevenBlackExtractor(), nil
	// blp_fakenews is misnamed: it is StevenBlack's fake news hosts list and
	// should become steven_black_fakenews. List IDs are persisted (profiles,
	// query logs, exports), so a rename must cover every stored copy, and the
	// new prefix also switches it to the StevenBlack extractor. Until then the
	// hosts-tolerant Domains extractor parses its domains correctly.
	case strings.HasPrefix(blocklistID, "blp_"):
		return NewDomainsExtractor(), nil
	case strings.HasPrefix(blocklistID, "ut1_"):
		return NewDomainsExtractor(), nil
	case strings.HasPrefix(blocklistID, "shadowwhisperer_"):
		return NewDomainsExtractor(), nil
	case strings.HasPrefix(blocklistID, "someonewhocares_"):
		return NewDomainsExtractor(), nil
	case strings.HasPrefix(blocklistID, "peter_lowe"):
		return NewDomainsExtractor(), nil
	case strings.HasPrefix(blocklistID, "1hosts_"):
		return NewDomainsExtractor(), nil
	case strings.HasPrefix(blocklistID, "certpl_"):
		return NewDomainsExtractor(), nil
	default:
		log.Error().Msg("Unknown blocklist ID")
		return nil, fmt.Errorf("unknown blocklist ID: %s", blocklistID)
	}
}
