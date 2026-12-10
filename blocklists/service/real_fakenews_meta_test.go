package service

import (
	"os"
	"regexp"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/ivpn/dns/blocklists/internal/extractor"
)

// specRef: #C11 - blp_fakenews is a StevenBlack hosts file parsed by the
// Domains extractor; its date and count come from the StevenBlack headers,
// not the time.Now() and line-count fallbacks. Expectations are read from the
// fixture so a fixture refresh keeps the test valid.
func TestRealFakenews_ReadsStevenBlackHeaders(t *testing.T) {
	raw, err := os.ReadFile("testdata/real/blp_fakenews.txt")
	if err != nil {
		t.Fatal(err)
	}
	dateLine := regexp.MustCompile(`(?m)^# Date: (.+)$`).FindSubmatch(raw)
	countLine := regexp.MustCompile(`(?m)^# Number of unique domains: ([\d,]+)$`).FindSubmatch(raw)
	if dateLine == nil || countLine == nil {
		t.Fatal("fixture lacks the StevenBlack # Date: / # Number of unique domains: headers")
	}
	wantDate, err := time.Parse(extractor.StevenBlackTimeFormat, strings.TrimSpace(string(dateLine[1])))
	if err != nil {
		t.Fatal(err)
	}
	wantCount, err := strconv.Atoi(strings.ReplaceAll(string(countLine[1]), ",", ""))
	if err != nil {
		t.Fatal(err)
	}

	e, err := extractor.NewExtractor("blp_fakenews")
	if err != nil {
		t.Fatal(err)
	}
	lastModified, _, entries, err := e.ExtractMetadata(raw)
	if err != nil {
		t.Fatal(err)
	}
	if !lastModified.Equal(wantDate.UTC()) {
		t.Errorf("lastModified = %v, want the # Date: header %v", lastModified, wantDate.UTC())
	}
	if entries != wantCount {
		t.Errorf("entries = %d, want %d from # Number of unique domains", entries, wantCount)
	}
}
