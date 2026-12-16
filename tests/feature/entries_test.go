package feature_test

import (
	"fmt"
	"testing"

	"go.laravel.com/laraveltest"

	"timelog/internal/api"
	"timelog/tests"
)

func project(admin *laraveltest.Client, name string) api.Project {
	return admin.PostJSON("/api/projects", fields{"name": name}).AssertCreated().JSON[api.Project]()
}

func membership(p api.Project, u api.User) string {
	return fmt.Sprintf("/api/projects/%d/members/%d", p.ID, u.ID)
}

func entryPath(id int64) string   { return fmt.Sprintf("/api/entries/%d", id) }
func commentPath(id int64) string { return fmt.Sprintf("/api/comments/%d", id) }

func logTime(c *laraveltest.Client, p api.Project, day string, minutes int) api.Entry {
	return c.PostJSON("/api/entries", fields{
		"project_id": p.ID, "minutes": minutes, "date": day,
	}).AssertCreated().JSON[api.Entry]()
}

func TestStaffWorkflow(t *testing.T) {
	c := tests.New(t)
	admin := createTenant(c, "north")
	projectA, projectB := project(admin, "Build"), project(admin, "Review")
	sam, sky := createUser(admin, "Sam", api.Staff), createUser(admin, "Sky", api.Staff)
	staff, peer := signIn(c, "north", sam.Email), signIn(c, "north", sky.Email)
	path := membership(projectA, sam)
	admin.PutJSON(path, nil).AssertNoContent()
	admin.PutJSON(path, nil).AssertNoContent()
	admin.PutJSON(membership(projectA, sky), nil).AssertNoContent()
	staff.GetJSON("/api/projects").AssertOK().AssertSee("Build").AssertDontSee("Review")
	staff.GetJSON(fmt.Sprintf("/api/projects/%d/members", projectA.ID)).AssertForbidden()
	staff.PutJSON(membership(projectB, sam), nil).AssertForbidden()
	staff.PostJSON("/api/projects", fields{"name": "Oops"}).AssertForbidden()
	staff.PostJSON("/api/entries", fields{"project_id": projectB.ID, "date": "2026-02-28", "minutes": 90}).AssertNotFound()
	staff.PostJSON("/api/entries", fields{"project_id": projectA.ID, "date": "2026-02-28", "minutes": 90, "user_id": sky.ID}).AssertForbidden()
	e := staff.PostJSON("/api/entries", fields{
		"project_id": projectA.ID, "date": "2026-02-28", "minutes": 90, "description": "Implementation", "comment": "First",
	}).AssertCreated().JSON[api.Entry]()
	if e.UserID != sam.ID || e.Project != projectA.Name || e.Minutes != 90 || e.Closed || len(e.Comments) != 1 || e.Comments[0].Text != "First" {
		t.Fatalf("unexpected entry %+v", e)
	}
	url := entryPath(e.ID)
	peer.GetJSON(url).AssertNotFound()
	peer.GetJSON("/api/entries").AssertOK().AssertDontSee("Implementation")
	peer.PatchJSON(url, fields{"minutes": 1}).AssertNotFound()
	peer.PostJSON(url+"/comments", fields{"text": "no"}).AssertNotFound()
	peer.PatchJSON(commentPath(e.Comments[0].ID), fields{"text": "no"}).AssertNotFound()
	staff.PatchJSON(url, fields{"user_id": sky.ID}).AssertForbidden()
	staff.PatchJSON(url, fields{"project_id": projectB.ID}).AssertNotFound()
	staff.DeleteJSON(url).AssertForbidden()
	edited := staff.PatchJSON(url, fields{"minutes": 45, "description": "", "date": "2026-03-01"}).AssertOK().JSON[api.Entry]()
	if edited.Minutes != 45 || edited.Description != "" || edited.Date != "2026-03-01" || edited.UserID != sam.ID {
		t.Fatalf("bad edit %+v", edited)
	}
	comment := staff.PostJSON(url+"/comments", fields{"text": "Ready"}).AssertCreated().JSON[api.Comment]()
	staff.PatchJSON(commentPath(comment.ID), fields{"text": "Reviewed"}).AssertOK().AssertSee("Reviewed")
	note := admin.PostJSON(url+"/comments", fields{"text": "Manager"}).AssertCreated().JSON[api.Comment]()
	staff.PatchJSON(commentPath(note.ID), fields{"text": "no"}).AssertForbidden()
	admin.PatchJSON(commentPath(comment.ID), fields{"text": "Confirmed"}).AssertOK()
	admin.DeleteJSON(commentPath(note.ID)).AssertNoContent()
	admin.DeleteJSON(path).AssertNoContent()
	staff.GetJSON(url).AssertNotFound()
	staff.PatchJSON(url, fields{"minutes": 100}).AssertNotFound()
	staff.PatchJSON(commentPath(comment.ID), fields{"text": "Oops"}).AssertNotFound()
	admin.GetJSON(url).AssertOK().AssertSee("Confirmed").AssertDontSee("Manager")
	admin.PatchJSON(url, fields{"user_id": sky.ID, "minutes": 100}).AssertOK()
	peer.GetJSON(url).AssertOK()
	admin.DeleteJSON(url).AssertNoContent()
	admin.GetJSON(url).AssertNotFound()
}

func TestEntryValidation(t *testing.T) {
	admin := createTenant(tests.New(t), "north")
	p := project(admin, "Support")
	for _, f := range []fields{
		{"project_id": p.ID, "date": "2026-02-29", "minutes": 1},
		{"project_id": p.ID, "date": "2026-01-01", "minutes": 0},
		{"project_id": p.ID, "date": "2026-01-01", "minutes": 1441},
		{"project_id": p.ID, "date": "2026-01-01", "minutes": 1.5},
		{"project_id": p.ID, "date": "2026-01-01", "minutes": -1},
		{"date": "2026-01-01", "minutes": 1},
	} {
		admin.PostJSON("/api/entries", f).AssertUnprocessable()
	}
	e := logTime(admin, p, "2024-02-29", 1440)
	path := entryPath(e.ID)
	for _, f := range []fields{{}, {"minutes": 0}, {"minutes": nil}, {"date": "2026-03-32"}, {"date": ""}, {"project_id": 0}} {
		admin.PatchJSON(path, f).AssertUnprocessable()
	}
	admin.PostJSON(path+"/comments", fields{"text": "  "}).AssertUnprocessable()
	admin.GetJSON("/api/entries/0").AssertNotFound()
	admin.PostJSON("/api/projects", fields{"name": "Support"}).AssertConflict()
	admin.PostJSON("/api/projects", fields{"name": "  "}).AssertUnprocessable()
}

func TestCrossTenantIsolation(t *testing.T) {
	c := tests.New(t)
	a, b := createTenant(c, "one"), createTenant(c, "two")
	p, q := project(a, "Alpha"), project(b, "Beta")
	u, v := createUser(a, "Sam", api.Staff), createUser(b, "Sam", api.Staff)
	a.PutJSON(membership(q, u), nil).AssertNotFound()
	a.PutJSON(membership(p, v), nil).AssertNotFound()
	a.GetJSON(fmt.Sprintf("/api/projects/%d/members", q.ID)).AssertNotFound()
	a.PatchJSON(fmt.Sprintf("/api/projects/%d", q.ID), fields{"name": "Oops"}).AssertNotFound()
	a.PostJSON("/api/entries", fields{"user_id": v.ID, "date": "2026-06-01", "project_id": p.ID, "minutes": 1}).AssertNotFound()
	a.PostJSON("/api/entries", fields{"user_id": u.ID, "date": "2026-06-01", "project_id": q.ID, "minutes": 1}).AssertNotFound()
	e := logTime(b, q, "2026-06-01", 60)
	path := entryPath(e.ID)
	note := b.PostJSON(path+"/comments", fields{"text": "Confidential"}).AssertCreated().JSON[api.Comment]()
	a.GetJSON("/api/projects").AssertOK().AssertDontSee("Beta")
	a.GetJSON("/api/entries").AssertOK().AssertDontSee("Beta")
	a.GetJSON("/api/export.csv?month=2026-06").AssertOK().AssertDontSee("Beta").AssertDontSee("Confidential")
	a.GetJSON(path).AssertNotFound()
	a.PatchJSON(path, fields{"minutes": 2}).AssertNotFound()
	a.DeleteJSON(path).AssertNotFound()
	a.PostJSON(path+"/comments", fields{"text": "no"}).AssertNotFound()
	a.PatchJSON(commentPath(note.ID), fields{"text": "no"}).AssertNotFound()
	a.DeleteJSON(commentPath(note.ID)).AssertNotFound()
	a.PutJSON("/api/closed-months/2026-06", nil).AssertCreated()
	b.GetJSON("/api/closed-months").AssertOK().AssertDontSee("2026-06")
	b.PatchJSON(path, fields{"minutes": 2}).AssertOK()
	logTime(b, q, "2026-06-02", 10)
}
