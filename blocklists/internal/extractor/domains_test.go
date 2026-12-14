package extractor

import (
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
)

func TestDomainsExtractor_Convert(t *testing.T) {
	tests := []struct {
		name    string
		input   string
		want    string
		wantErr bool
	}{
		{
			name:  "basic input",
			input: "example.com\nexample.org",
			want:  "example.com\nexample.org",
		},
		{
			// specRef: #D20 - hosts-format lines (e.g. blp_fakenews, a StevenBlack list)
			// have their leading IP stripped.
			name:  "hosts format with leading IP",
			input: "0.0.0.0 evil.com\n127.0.0.1 ads.example.org\nplain.example.net",
			want:  "evil.com\nads.example.org\nplain.example.net",
		},
		{
			name:  "comments and blanks skipped",
			input: "# header\n\n! comment\nexample.com",
			want:  "example.com",
		},
		{
			name:    "empty input",
			input:   "",
			want:    "",
			wantErr: false,
		},
	}

	extractor := NewDomainsExtractor()

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got, _, err := extractor.Convert([]byte(tt.input))
			if tt.wantErr {
				assert.Error(t, err)
				return
			}
			assert.NoError(t, err)
			assert.Equal(t, tt.want, string(got))
		})
	}
}

func TestDomainsExtractor_ExtractMetadata(t *testing.T) {
	tests := []struct {
		name             string
		input            string
		wantLastModified time.Time
		wantVersion      string
		wantNumEntries   int
		wantErr          bool
		checkDateApprox  bool // if true, check date is recent instead of exact
	}{
		{
			name: "block list project format with ISO date and comma-separated count",
			input: `# Title: BlockListProject Gambling
# Last modified: 2024-01-15
# Entries: 12,345
example.com
example.org`,
			wantLastModified: time.Date(2024, 1, 15, 0, 0, 0, 0, time.UTC),
			wantVersion:      "",
			wantNumEntries:   12345,
			wantErr:          false,
		},
		{
			name: "block list project format with full timestamp",
			input: `# Last modified: 2024-03-20 10:30:00 UTC
# Number of Entries: 5000
gambling-site.com
poker-online.net`,
			wantLastModified: time.Date(2024, 3, 20, 10, 30, 0, 0, time.UTC),
			wantVersion:      "",
			wantNumEntries:   5000,
			wantErr:          false,
		},
		{
			name: "no headers at all - fallback behavior for UT1/ShadowWhisperer",
			input: `dating-site.com
match-making.net
love-app.org`,
			wantVersion:     "",
			wantNumEntries:  3,
			wantErr:         false,
			checkDateApprox: true,
		},
		{
			name:            "empty input",
			input:           "",
			wantVersion:     "",
			wantNumEntries:  0,
			wantErr:         false,
			checkDateApprox: true,
		},
		{
			name: "comment-only input",
			input: `# This is a blocklist
# Another comment
! AdBlock-style comment`,
			wantVersion:     "",
			wantNumEntries:  0,
			wantErr:         false,
			checkDateApprox: true,
		},
		{
			name: "mixed whitespace and comments",
			input: `# Header comment
  example.com
	tabs.org
! adblock comment

normal.net`,
			wantVersion:     "",
			wantNumEntries:  3,
			wantErr:         false,
			checkDateApprox: true,
		},
		{
			// specRef: #C11 - StevenBlack hosts headers in a Domains-extractor list
			name: "steven black hosts headers",
			input: `# Title: StevenBlack/hosts extension fakenews
# Date: 03 December 2026 02:07:27 (UTC)
# Number of unique domains: 2,187
0.0.0.0 fake.example
0.0.0.0 news.example`,
			wantLastModified: time.Date(2026, 12, 3, 2, 7, 27, 0, time.UTC),
			wantVersion:      "",
			wantNumEntries:   2187,
			wantErr:          false,
		},
		{
			// specRef: #C11 - a Last modified line wins over an earlier Date line
			name: "last modified preferred over date",
			input: `# Date: 01 January 2019 00:00:00 (UTC)
# Last modified: 2026-12-01
example.com`,
			wantLastModified: time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC),
			wantVersion:      "",
			wantNumEntries:   1,
			wantErr:          false,
		},
		{
			// specRef: #C11 - minute-precision StevenBlack date
			name: "steven black date without seconds",
			input: `# Date: 25 November 2023 20:53 (UTC)
0.0.0.0 fake.example`,
			wantLastModified: time.Date(2023, 11, 25, 20, 53, 0, 0, time.UTC),
			wantVersion:      "",
			wantNumEntries:   1,
			wantErr:          false,
		},
		{
			name: "entries header without date",
			input: `# Entries: 2
one.com
two.com`,
			wantVersion:     "",
			wantNumEntries:  2,
			wantErr:         false,
			checkDateApprox: true,
		},
		{
			name: "date header without entries count",
			input: `# Last modified: 2024-06-01
domain1.com
domain2.com
domain3.com`,
			wantLastModified: time.Date(2024, 6, 1, 0, 0, 0, 0, time.UTC),
			wantVersion:      "",
			wantNumEntries:   3,
			wantErr:          false,
		},
		{
			// specRef: #C11 — someonewhocares "Last updated: <day>, <date> at <time> GMT".
			name: "someonewhocares 'Last updated ... at ... GMT'",
			input: `# This hosts file is brought to you by Dan Pollock
# Last updated: Wed, 10 Jun 2026 at 00:35:57 GMT
0.0.0.0 ads234.com
0.0.0.0 media.fastclick.net`,
			wantLastModified: time.Date(2026, 6, 10, 0, 35, 57, 0, time.UTC),
			wantVersion:      "",
			wantNumEntries:   2,
			wantErr:          false,
		},
		{
			// specRef: #C11 — Peter Lowe/yoyo lowercase "last updated" (RFC1123) + "entries".
			name: "peter lowe 'last updated' RFC1123 with entries count",
			input: `# Blocklist for use with hosts files
# last updated:   Tue, 09 Jun 2026 14:53:58 GMT
# entries:        3509
127.0.0.1 101com.com
127.0.0.1 180hits.de`,
			wantLastModified: time.Date(2026, 6, 9, 14, 53, 58, 0, time.UTC),
			wantVersion:      "",
			wantNumEntries:   3509,
			wantErr:          false,
		},
		{
			// specRef: #C11 — 1Hosts fractional-second ISO date + "|Count: N rules!".
			name: "1hosts RFC3339Nano date and '|Count: N rules' line",
			input: `# Title: 1Hosts (Lite)
# Last modified: 2026-06-09T10:59:53.132Z
#  |Count: 197,654 rules!
00000.uno
000nethost.com`,
			wantLastModified: time.Date(2026, 6, 9, 10, 59, 53, 132000000, time.UTC),
			wantVersion:      "",
			wantNumEntries:   197654,
			wantErr:          false,
		},
	}

	extractor := NewDomainsExtractor()

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			lastModified, version, numEntries, err := extractor.ExtractMetadata([]byte(tt.input))

			if tt.wantErr {
				assert.Error(t, err)
				return
			}

			assert.NoError(t, err)
			assert.Equal(t, tt.wantVersion, version)
			assert.Equal(t, tt.wantNumEntries, numEntries)

			if tt.checkDateApprox {
				// Date should be recent (within last minute)
				assert.WithinDuration(t, time.Now().UTC(), lastModified, time.Minute)
			} else {
				assert.Equal(t, tt.wantLastModified, lastModified)
			}
		})
	}
}

func TestDomainsExtractor_ProcessLine(t *testing.T) {
	tests := []struct {
		name    string
		line    string
		want    string
		wantErr bool
	}{
		{
			name: "normal domain",
			line: "example.com",
			want: "example.com",
		},
		{
			name: "domain with leading whitespace",
			line: "  example.com  ",
			want: "example.com",
		},
		{
			name: "domain with tabs",
			line: "\texample.com\t",
			want: "example.com",
		},
		{
			name: "hash comment",
			line: "# This is a comment",
			want: "",
		},
		{
			name: "exclamation comment",
			line: "! AdBlock comment",
			want: "",
		},
		{
			name: "empty line",
			line: "",
			want: "",
		},
		{
			name: "whitespace-only line",
			line: "   ",
			want: "",
		},
	}

	extractor := NewDomainsExtractor()

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got, err := extractor.ProcessLine(tt.line)
			if tt.wantErr {
				assert.Error(t, err)
				return
			}
			assert.NoError(t, err)
			assert.Equal(t, tt.want, got)
		})
	}
}

func TestParseFlexibleDate(t *testing.T) {
	tests := []struct {
		name  string
		input string
		want  time.Time
		ok    bool
	}{
		{
			name:  "ISO date",
			input: "2024-01-15",
			want:  time.Date(2024, 1, 15, 0, 0, 0, 0, time.UTC),
			ok:    true,
		},
		{
			name:  "ISO datetime with timezone",
			input: "2024-01-15 10:30:00 UTC",
			want:  time.Date(2024, 1, 15, 10, 30, 0, 0, time.UTC),
			ok:    true,
		},
		{
			name:  "RFC3339",
			input: "2024-01-15T10:30:00Z",
			want:  time.Date(2024, 1, 15, 10, 30, 0, 0, time.UTC),
			ok:    true,
		},
		{
			name:  "Hagezi-like format",
			input: "15 Jan 2024 10:30 UTC",
			want:  time.Date(2024, 1, 15, 10, 30, 0, 0, time.UTC),
			ok:    true,
		},
		{
			// specRef: #C11 — RFC1123 GMT normalized to UTC (Peter Lowe/yoyo).
			name:  "RFC1123 GMT",
			input: "Tue, 09 Jun 2026 14:53:58 GMT",
			want:  time.Date(2026, 6, 9, 14, 53, 58, 0, time.UTC),
			ok:    true,
		},
		{
			// specRef: #C11 — someonewhocares "... at ... GMT" format.
			name:  "day month year 'at' time GMT",
			input: "Wed, 10 Jun 2026 at 00:35:57 GMT",
			want:  time.Date(2026, 6, 10, 0, 35, 57, 0, time.UTC),
			ok:    true,
		},
		{
			// specRef: #C11 — 1Hosts fractional-second ISO 8601.
			name:  "RFC3339 with fractional seconds",
			input: "2026-06-09T10:59:53.132Z",
			want:  time.Date(2026, 6, 9, 10, 59, 53, 132000000, time.UTC),
			ok:    true,
		},
		{
			name:  "unparseable",
			input: "not a date",
			want:  time.Time{},
			ok:    false,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got, ok := parseFlexibleDate(tt.input)
			assert.Equal(t, tt.ok, ok)
			if ok {
				assert.Equal(t, tt.want, got)
			}
		})
	}
}
