package mongodb

import (
	"testing"
	"time"

	"go.mongodb.org/mongo-driver/bson"
)

// specRef: #K10 - the backfill matches only metadata without a content hash,
// and leaves the content time unset when none is known.
func TestBackfillFreshnessUpdate(t *testing.T) {
	when := time.Date(2026, 6, 23, 11, 49, 48, 0, time.UTC)
	filter, update := backfillFreshnessUpdate("blp_crypto", when, 30)
	wantFilter := bson.D{
		{Key: "blocklist_id", Value: "blp_crypto"},
		{Key: "content_hash", Value: bson.D{{Key: "$in", Value: bson.A{nil, ""}}}},
	}
	if !equalD(filter, wantFilter) {
		t.Errorf("filter = %v, want %v", filter, wantFilter)
	}
	wantSet := bson.D{{Key: "$set", Value: bson.D{{Key: "stale_after_days", Value: 30}, {Key: "content_changed_at", Value: when}}}}
	if !equalD(update, wantSet) {
		t.Errorf("update = %v, want %v", update, wantSet)
	}

	_, update = backfillFreshnessUpdate("blp_x", time.Time{}, 90)
	wantSet = bson.D{{Key: "$set", Value: bson.D{{Key: "stale_after_days", Value: 90}}}}
	if !equalD(update, wantSet) {
		t.Errorf("update without a date = %v, want %v", update, wantSet)
	}
}

func equalD(a, b bson.D) bool {
	x, err1 := bson.Marshal(a)
	y, err2 := bson.Marshal(b)
	return err1 == nil && err2 == nil && string(x) == string(y)
}
