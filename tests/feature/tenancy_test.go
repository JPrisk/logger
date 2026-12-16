package feature_test

import (
	"context"
	"testing"

	"go.laravel.com/db"

	"timelog/internal/api"
	"timelog/tests"
)

func TestDatabaseRejectsCrossTenantReferences(t *testing.T) {
	c := tests.New(t)
	north, south := createTenant(c, "north"), createTenant(c, "south")
	u := createUser(south, "South", api.Staff)
	p := project(north, "North")
	ctx := c.Context()
	tenant, err := db.SelectOne[int64](ctx, "select id from tenants where slug=?", "north")
	if err != nil {
		t.Fatal(err)
	}
	err = db.Transaction(ctx, func(tx context.Context) error {
		_, err := db.Exec(tx, "insert into assignments (tenant_id,project_id,user_id) values (?,?,?)", tenant, p.ID, u.ID)
		return err
	})
	if db.FailureOf(err) != db.ForeignKeyViolation {
		t.Fatalf("expected foreign key rejection, got %v", err)
	}
}

func TestTenantCannotBeSelectedByRequestData(t *testing.T) {
	c := tests.New(t)
	north, south := createTenant(c, "north"), createTenant(c, "south")
	id, err := db.SelectOne[int64](c.Context(), "select id from tenants where slug=?", "south")
	if err != nil {
		t.Fatal(err)
	}
	p := north.WithHeader("X-Tenant", "south").PostJSON("/api/projects", fields{
		"name": "Private", "tenant_id": id,
	}).AssertCreated().JSON[api.Project]()
	south.GetJSON("/api/projects").AssertOK().AssertDontSee("Private")
	north.PostJSON("/api/entries", fields{
		"tenant_id": id, "project_id": p.ID, "date": "2026-05-31", "minutes": 21, "closed": true,
	}).AssertCreated()
	south.GetJSON("/api/entries").AssertOK().AssertDontSee("Private")
	north.GetJSON("/api/entries").AssertOK().AssertSee("Private")
}

func TestEveryProtectedResourceNeedsAuthentication(t *testing.T) {
	c := tests.New(t)
	for _, path := range []string{"/api/me", "/api/users", "/api/projects", "/api/projects/1/members", "/api/entries", "/api/entries/1", "/api/closed-months", "/api/export.csv?month=2026-12"} {
		c.GetJSON(path).AssertUnauthorized()
	}
	for _, path := range []string{"/api/users", "/api/projects", "/api/entries", "/api/entries/1/comments"} {
		c.PostJSON(path, fields{}).AssertUnauthorized()
	}
	for _, path := range []string{"/api/users/1", "/api/projects/1", "/api/entries/1", "/api/comments/1"} {
		c.PatchJSON(path, fields{}).AssertUnauthorized()
	}
	for _, path := range []string{"/api/projects/1/members/1", "/api/closed-months/2026-12"} {
		c.PutJSON(path, nil).AssertUnauthorized()
	}
	for _, path := range []string{"/api/sessions/current", "/api/projects/1/members/1", "/api/entries/1", "/api/comments/1"} {
		c.DeleteJSON(path).AssertUnauthorized()
	}
}
