package feature_test

import (
	"encoding/csv"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"testing"

	"go.laravel.com/laraveltest"

	"timelog/internal/api"
	"timelog/tests"
)

func TestReportingIsReadOnly(t *testing.T) {
	c := tests.New(t)
	admin := createTenant(c, "north")
	p := project(admin, "New project")
	r := createUser(admin, "Rae", api.Reporting)
	worker := createUser(admin, "Tim", api.Staff)
	admin.PutJSON(membership(p, r), nil).AssertUnprocessable()
	admin.PutJSON(membership(p, worker), nil).AssertNoContent()
	reporter := signIn(c, "north", r.Email)
	staff := signIn(c, "north", worker.Email)
	e := logTime(staff, p, "2026-03-11", 50)
	path := entryPath(e.ID)
	comment := staff.PostJSON(path+"/comments", fields{"text": "Proof"}).AssertCreated().JSON[api.Comment]()
	reporter.GetJSON("/api/projects").AssertOK().AssertSee(p.Name)
	reporter.GetJSON(fmt.Sprintf("/api/projects/%d/members", p.ID)).AssertOK().AssertSee(worker.Email)
	reporter.GetJSON("/api/entries").AssertOK().AssertSee(worker.Email)
	reporter.GetJSON(path).AssertOK().AssertSee("Proof")
	reporter.GetJSON("/api/export.csv?month=2026-03").AssertOK().AssertSee("Proof")
	reporter.GetJSON("/api/closed-months").AssertOK()
	reporter.PostJSON("/api/entries", fields{}).AssertForbidden()
	reporter.PatchJSON(path, fields{"minutes": 2}).AssertForbidden()
	reporter.DeleteJSON(path).AssertForbidden()
	reporter.PostJSON(path+"/comments", fields{"text": "no"}).AssertForbidden()
	reporter.PatchJSON(commentPath(comment.ID), fields{"text": "no"}).AssertForbidden()
	reporter.DeleteJSON(commentPath(comment.ID)).AssertForbidden()
	reporter.PostJSON("/api/users", fields{}).AssertForbidden()
	reporter.PostJSON("/api/projects", fields{}).AssertForbidden()
	reporter.PatchJSON(fmt.Sprintf("/api/projects/%d", p.ID), fields{"name": "no"}).AssertForbidden()
	reporter.PutJSON(membership(p, worker), nil).AssertForbidden()
	reporter.DeleteJSON(membership(p, worker)).AssertForbidden()
	reporter.PutJSON("/api/closed-months/2026-03", nil).AssertForbidden()
	staff.GetJSON("/api/export.csv?month=2026-03").AssertForbidden()
	staff.PutJSON("/api/closed-months/2026-03", nil).AssertForbidden()
}

func TestCSVFiltersAndEscaping(t *testing.T) {
	c := tests.New(t)
	admin := createTenant(c, "acme")
	p := project(admin, "=Budget, \"Q1\"")
	manager := createUser(admin, "Rae", api.Reporting)
	reporter := signIn(c, "acme", manager.Email)
	for _, day := range []string{"2024-02-25", "2024-02-26", "2024-03-03", "2024-03-04"} {
		logTime(admin, p, day, 10)
	}
	e := admin.PostJSON("/api/entries", fields{
		"project_id": p.ID, "date": "2024-02-29", "minutes": 75,
		"description": "+a, \"b\"\nLine two", "comment": "First, comment",
	}).AssertCreated().JSON[api.Entry]()
	admin.PostJSON(entryPath(e.ID)+"/comments", fields{"text": "Another\nline"}).AssertCreated()
	for _, tc := range []struct {
		query string
		days  []string
	}{
		{"week=2024-02-29", []string{"2024-02-26", "2024-02-29", "2024-03-03"}},
		{"month=2024-02", []string{"2024-02-25", "2024-02-26", "2024-02-29"}},
		{"from=2024-02-29&to=2024-03-03", []string{"2024-02-29", "2024-03-03"}},
		{"from=2024-02-29&to=2024-02-29", []string{"2024-02-29"}},
		{"month=2025-01", nil},
	} {
		res := reporter.GetJSON("/api/export.csv?"+tc.query).AssertOK().AssertHeaderContains("Content-Type", "text/csv")
		lines, err := csv.NewReader(strings.NewReader(res.Body)).ReadAll()
		if err != nil || len(lines) == 0 || len(lines[0]) != 14 {
			t.Fatalf("bad CSV %v %v", lines, err)
		}
		var days []string
		for _, row := range lines[1:] {
			days = append(days, row[1])
			if row[1] != "2024-02-29" {
				continue
			}
			if row[3] != "'"+p.Name || row[7] != "75" || row[8] != "1.25" || row[9] != "'"+e.Description {
				t.Fatalf("bad row %q", row)
			}
			var comments []api.Comment
			if err := json.Unmarshal([]byte(row[10]), &comments); err != nil || len(comments) != 2 || comments[1].Text != "Another\nline" {
				t.Fatalf("bad comments %v (%v)", comments, err)
			}
		}
		if !slices.Equal(days, tc.days) {
			t.Fatalf("%s got %v, expected %v", tc.query, days, tc.days)
		}
	}
	for _, q := range []string{"", "from=2024-02-01", "to=2024-02-01", "from=2024-02-28&to=2024-01-01", "week=2024-02-30", "month=2024-13", "month=2024-02&week=2024-02-02", "month=2024-01&month=2024-02", "month=2024-03&user_id=-1", "month=2024-02&typo=1"} {
		reporter.GetJSON("/api/export.csv?" + q).AssertUnprocessable()
	}
}

func TestMonthLock(t *testing.T) {
	c := tests.New(t)
	admin := createTenant(c, "acme")
	p := project(admin, "Original")
	sam := createUser(admin, "Sam", api.Staff)
	admin.PutJSON(membership(p, sam), nil).AssertNoContent()
	staff := signIn(c, "acme", sam.Email)
	e := logTime(staff, p, "2026-01-31", 90)
	open := logTime(staff, p, "2026-02-01", 30)
	path := entryPath(e.ID)
	note := staff.PostJSON(path+"/comments", fields{"text": "Keep"}).AssertCreated().JSON[api.Comment]()
	admin.PutJSON("/api/closed-months/2026-99", nil).AssertUnprocessable()
	month := admin.PutJSON("/api/closed-months/2026-01", nil).AssertCreated().JSON[api.Month]()
	if month.Minutes != 90 || month.Entries != 1 || month.Month != "2026-01" {
		t.Fatalf("wrong closure %+v", month)
	}
	admin.PutJSON("/api/closed-months/2026-01", nil).AssertConflict()
	admin.GetJSON("/api/closed-months").AssertOK().AssertSee("2026-01")
	for _, client := range []*laraveltest.Client{admin, staff} {
		client.PostJSON("/api/entries", fields{"date": "2026-01-01", "project_id": p.ID, "minutes": 10}).AssertConflict()
		client.PatchJSON(path, fields{"date": "2026-02-02"}).AssertConflict()
		client.PatchJSON(path, fields{"minutes": 1}).AssertConflict()
		client.PatchJSON(entryPath(open.ID), fields{"date": "2026-01-05"}).AssertConflict()
		client.PostJSON(path+"/comments", fields{"text": "new"}).AssertConflict()
		client.PatchJSON(commentPath(note.ID), fields{"text": "changed"}).AssertConflict()
		client.PatchJSON(entryPath(open.ID), fields{"minutes": 75}).AssertOK()
	}
	admin.DeleteJSON(path).AssertConflict()
	admin.DeleteJSON(commentPath(note.ID)).AssertConflict()
	previous := admin.GetJSON("/api/export.csv?month=2026-01").AssertOK().AssertSee("Keep").Body
	admin.PatchJSON(fmt.Sprintf("/api/users/%d", sam.ID), fields{"name": "New name", "email": "new@example.com"}).AssertOK()
	admin.PatchJSON(fmt.Sprintf("/api/projects/%d", p.ID), fields{"name": "Renamed"}).AssertOK()
	admin.GetJSON(entryPath(open.ID)).AssertOK().AssertSee("Renamed").AssertSee("New name")
	if current := admin.GetJSON("/api/export.csv?month=2026-01").AssertOK().Body; previous != current {
		t.Fatalf("closed month changed\nbefore %v\nafter %v", previous, current)
	}
}
