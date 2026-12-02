package model

import (
	"fmt"
	"strings"
	"time"

	"go.mongodb.org/mongo-driver/bson/primitive"
)

const (
	BlocklistTypePublic = "public"

	// ContentKindExceptions marks a BlocklistContent document holding the
	// list's own exception domains (@@ rules) rather than block domains.
	ContentKindExceptions = "exceptions"
)

// BlocklistMetadata is a blocklist model
type BlocklistMetadata struct {
	ID          primitive.ObjectID `json:"id" bson:"_id"`
	BlocklistID string             `json:"blocklist_id" bson:"blocklist_id" binding:"required"`
	Name        string             `json:"name" binding:"required"`        // conventional blocklist name, displayed to the user
	Description string             `json:"description" binding:"required"` // displayed to the user
	Entries     int                `json:"entries"`
	// ExceptionEntries is the number of exception domains published alongside
	// the block set; 0 means no companion exception set is expected to exist
	// (drives the freshness backstop's EXISTS check).
	ExceptionEntries int       `json:"exception_entries" bson:"exception_entries"`
	Homepage         string    `json:"homepage"`
	SourceUrl        string    `json:"source_url" bson:"source_url"`
	LastModified     time.Time `json:"last_modified" bson:"last_modified"`
	// UpdatedAt is when this service last published the list (Redis + Mongo).
	// Unlike LastModified (the upstream's own header date) it is our publish
	// timestamp, used by peer instances to skip refreshing a fresh source.
	UpdatedAt time.Time `json:"updated_at" bson:"updated_at"`
	// ContentHash is the SHA-256 of the last published domain and exception
	// sets; ContentChangedAt moves only when it changes (spec K1-K5). Both
	// are computed, never read from source files.
	ContentHash      string    `json:"-" bson:"content_hash"`
	ContentChangedAt time.Time `json:"-" bson:"content_changed_at"`
	// StaleAfterDays is how long the content may stay unchanged before the
	// list counts as stale; it follows the source's normal update cadence.
	StaleAfterDays int      `json:"stale_after_days" bson:"stale_after_days"`
	Version        string   `json:"version"`
	Tags           []string `json:"tags"`
	Type           string   `json:"type"`                       // ownership: currently always "public" (platform-provided)
	Kind           string   `json:"kind" bson:"kind"`           // general, category, security
	Category       string   `json:"category" bson:"category"`   // category key (only when kind=category)
	Intensity      []string `json:"intensity" bson:"intensity"` // basic, comprehensive, restrictive
	Default        bool     `json:"default"`                    // default blocklist is enabled when profile is created
	Syntax         string   `json:"syntax"`
	Schedule       string   `json:"schedule"`
}

// BlocklistContent contains the actual blocklist data
type BlocklistContent struct {
	ID          primitive.ObjectID `json:"id" bson:"_id"`
	BlocklistID string             `json:"blocklist_id" bson:"blocklist_id"`
	Part        int                `json:"part" bson:"part"`
	Kind        string             `json:"kind,omitempty" bson:"kind,omitempty"` // "" = block domains, "exceptions" = exception domains
	Data        []byte             `json:"-" bson:"data"`
}

// NewBlocklistContent creates a new blocklist content
func NewBlocklistContent(blocklistId string, partNum int, data []string) (*BlocklistContent, error) {
	if blocklistId == "" {
		return nil, fmt.Errorf("blocklist_id cannot be empty")
	}

	return &BlocklistContent{
		ID:          primitive.NewObjectID(),
		BlocklistID: blocklistId,
		Part:        partNum,
		Data:        []byte(strings.Join(data, "\n")),
	}, nil
}
