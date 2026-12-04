package mongodb

import (
	"testing"

	"go.mongodb.org/mongo-driver/bson"
	"go.mongodb.org/mongo-driver/bson/primitive"
)

// specRef: #H7 - deletes name what they delete; a filter that would match
// every document is refused instead of wiping the collection.
func TestDeleteFilters_RefuseEmptySelection(t *testing.T) {
	for name, f := range map[string]map[string]any{
		"no keys":          {},
		"empty id":         {"blocklist_id": ""},
		"slice of ids":     {"blocklist_id": []string{"a"}},
		"unknown key only": {"name": "a"},
		"regex":            {"blocklist_id": map[string]any{"$regex": ".*"}},
		"default flag":     {"default": false},
	} {
		if _, err := metadataDeleteFilter(f); err == nil {
			t.Errorf("metadataDeleteFilter(%s) = nil error, want refusal", name)
		}
		if _, err := contentDeleteFilter(f); err == nil {
			t.Errorf("contentDeleteFilter(%s) = nil error, want refusal", name)
		}
	}
}

// specRef: #H7
func TestDeleteFilters_SelectOneList(t *testing.T) {
	got, err := metadataDeleteFilter(map[string]any{"blocklist_id": "a"})
	if err != nil || len(got) != 1 || got[0].Value != "a" {
		t.Fatalf("metadataDeleteFilter = %v, %v", got, err)
	}
	got, err = contentDeleteFilter(map[string]any{"blocklist_id": "a"})
	if err != nil || len(got) != 1 || got[0].Value != "a" {
		t.Fatalf("contentDeleteFilter = %v, %v", got, err)
	}
	ids := []primitive.ObjectID{primitive.NewObjectID()}
	got, err = contentDeleteFilter(map[string]any{"_id": ids})
	want := bson.D{{Key: "_id", Value: bson.D{{Key: "$in", Value: ids}}}}
	if err != nil || len(got) != 1 || got[0].Key != want[0].Key {
		t.Fatalf("contentDeleteFilter(_id) = %v, %v", got, err)
	}
}
