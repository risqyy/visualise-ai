package mcptools

import (
	"reflect"
	"slices"
	"testing"
	"time"

	"github.com/risqyy/visualise-ai/backend/internal/readapi"
	"github.com/risqyy/visualise-ai/backend/internal/store"
)

// useLinguisticOrder gives a column the order many PostgreSQL installations use
// by default: "a" before "B" and hyphens ignored, unlike Go's byte order.
func (f *fixture) useLinguisticOrder(table, column string) {
	f.t.Helper()
	collate := func(name string) error {
		if err := f.db.Exec(`ALTER TABLE ` + table + ` ALTER COLUMN ` + column + ` TYPE text COLLATE "` + name + `"`).Error; err != nil {
			return err
		}
		// Open connections still hold statements prepared for the old type.
		pool, err := f.db.DB()
		if err == nil {
			pool.SetMaxIdleConns(0)
			pool.SetMaxIdleConns(2)
		}
		return err
	}
	if err := f.db.Exec(`CREATE COLLATION IF NOT EXISTS test_linguistic (provider = icu, locale = 'en-u-ka-shifted')`).Error; err != nil {
		f.t.Fatal(err)
	}
	if err := collate("test_linguistic"); err != nil {
		f.t.Fatal(err)
	}
	f.t.Cleanup(func() {
		if err := collate("default"); err != nil {
			f.t.Error(err)
		}
	})
}

// walk follows nextCursor one item at a time.
func (f *fixture) walk(tool string, args map[string]any, id func(any) string) []string {
	f.t.Helper()
	ids := []string{}
	args["limit"] = 1
	for range 1000 {
		page := f.call(tool, args, "")
		for _, item := range page["items"].([]any) {
			ids = append(ids, id(item))
		}
		next, more := page["nextCursor"].(string)
		if !more {
			return ids
		}
		args["cursor"] = next
	}
	f.t.Fatalf("%s never ends", tool)
	return nil
}

func TestPagesAreCompleteWhateverTheDatabaseCollation(t *testing.T) {
	f := setup(t)
	f.open("root-agent")
	f.useLinguisticOrder("architecture_views", "view_id")
	f.useLinguisticOrder("projects", "project_id")
	want := []string{"B-view", "a-view", "c-view"}
	for _, id := range want {
		f.call("visualise_view_put", viewArgs(f, id, 0, 0), "")
	}

	if got := f.walk("visualise_views_list", f.readArgs(), func(item any) string { return item.(map[string]any)["viewId"].(string) }); !reflect.DeepEqual(got, want) {
		t.Fatalf("MCP views %v, want %v", got, want)
	}

	got, cursor := []string{}, ""
	for range want {
		page, err := readapi.New(f.db).Views(t.Context(), f.project, "1", cursor)
		if err != nil {
			t.Fatal(err)
		}
		for _, item := range page.Items {
			got = append(got, item.ViewID)
		}
		if page.NextCursor == nil {
			break
		}
		cursor = *page.NextCursor
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("REST views %v, want %v", got, want)
	}

	now := time.Now().UTC()
	// Byte order puts "-z" before "a"; an order that ignores hyphens does not.
	for _, id := range []string{f.project + "-z", f.project + "a"} {
		if err := f.db.Create(&store.Project{ProjectID: id, FirstSeenAt: now, LastEventAt: now}).Error; err != nil {
			t.Fatal(err)
		}
	}
	// Other tests leave their projects behind, so compare with what is there.
	all := []string{}
	if err := f.db.Model(&store.Project{}).Pluck("project_id", &all).Error; err != nil {
		t.Fatal(err)
	}
	slices.Sort(all)
	projects := f.walk("visualise_projects_list", map[string]any{"contractVersion": "2.0.0"}, func(item any) string { return item.(string) })
	if !reflect.DeepEqual(projects, all) {
		t.Fatalf("projects %v, want %v", projects, all)
	}
}
