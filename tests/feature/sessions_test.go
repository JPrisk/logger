package feature_test

import (
	"fmt"
	"testing"
	"time"

	"go.laravel.com/db"
	"go.laravel.com/laraveltest"

	"timelog/internal/api"
	"timelog/tests"
)

type fields = map[string]any

const password = "test password 124!"
const adminEmail = "admin@example.com"

func createTenant(c *laraveltest.Client, slug string) *laraveltest.Client {
	c.Command("tenant:create --slug="+slug+" --name=Company --admin=Alex --email="+adminEmail,
		laraveltest.Answer("Admin password (at least 12 characters)", password)).AssertSuccessful()
	return signIn(c, slug, adminEmail)
}

func signIn(c *laraveltest.Client, slug, email string) *laraveltest.Client {
	session := c.PostJSON("/api/sessions", fields{
		"tenant": slug, "email": email, "password": password,
	}).AssertCreated().AssertHeader("Cache-Control", "no-store").AssertDontSee("password").JSON[api.Session]()
	return c.WithToken(session.Token)
}

func createUser(admin *laraveltest.Client, name, role string) api.User {
	return admin.PostJSON("/api/users", fields{
		"name": name, "email": name + "@example.com", "role": role, "password": password,
	}).AssertCreated().AssertDontSee("password").JSON[api.User]()
}

func TestAuthenticationAndRevocation(t *testing.T) {
	c := tests.New(t)
	c.GetJSON("/api/me").AssertUnauthorized()
	c.WithToken("invalid").GetJSON("/api/users").AssertUnauthorized()
	admin := createTenant(c, "north")
	me := admin.GetJSON("/api/me").AssertOK().AssertDontSee("digest").JSON[api.Identity]()
	if me.Tenant != "north" || me.User.Role != api.Admin || me.User.ID <= 0 {
		t.Fatalf("unexpected identity %+v", me)
	}
	for _, f := range []fields{
		{"tenant": "north", "email": adminEmail, "password": "wrong"},
		{"tenant": "south", "email": adminEmail, "password": password},
		{"tenant": "north", "email": "missing@example.com", "password": password},
	} {
		c.PostJSON("/api/sessions", f).AssertUnauthorized()
	}
	second := signIn(c, "north", adminEmail)
	admin.DeleteJSON("/api/sessions/current").AssertNoContent()
	admin.GetJSON("/api/me").AssertUnauthorized()
	second.GetJSON("/api/me").AssertOK()
	second.Travel(31 * 24 * time.Hour).GetJSON("/api/me").AssertUnauthorized()
}

func TestUserManagement(t *testing.T) {
	c := tests.New(t)
	admin := createTenant(c, "one")
	other := createTenant(c, "two")
	me := admin.GetJSON("/api/me").AssertOK().JSON[api.Identity]()
	self := fmt.Sprintf("/api/users/%d", me.User.ID)
	admin.PatchJSON(self, fields{"active": false}).AssertConflict()
	admin.PatchJSON(self, fields{"role": "staff"}).AssertConflict()
	other.PatchJSON(self, fields{"name": "Cross tenant"}).AssertNotFound()
	admin.PostJSON("/api/users", fields{"name": "X", "role": "owner", "email": "bad", "password": "a"}).
		AssertUnprocessable().AssertInvalid("role", "email", "password")
	worker := createUser(admin, "Sam", api.Staff)
	createUser(other, "Sam", api.Staff)
	admin.PostJSON("/api/users", fields{"name": "X", "email": "SAM@example.com", "role": api.Staff, "password": password}).AssertConflict()
	staff := signIn(c, "one", worker.Email)
	staff.GetJSON("/api/users").AssertForbidden()
	staff.PostJSON("/api/users", fields{}).AssertForbidden()
	path := fmt.Sprintf("/api/users/%d", worker.ID)
	admin.PatchJSON(path, fields{"role": api.Reporting}).AssertOK()
	staff.GetJSON("/api/me").AssertUnauthorized()
	reports := signIn(c, "one", worker.Email)
	users := reports.GetJSON("/api/users").AssertOK().AssertDontSee("password").JSON[[]api.User]()
	if len(users) != 2 {
		t.Fatalf("got %d tenant users", len(users))
	}
	reports.PatchJSON(path, fields{"role": api.Admin}).AssertForbidden()
	admin.PatchJSON(path, fields{"active": false}).AssertOK()
	reports.GetJSON("/api/me").AssertUnauthorized()
	c.PostJSON("/api/sessions", fields{"tenant": "one", "email": worker.Email, "password": password}).AssertUnauthorized()
	admin.AssertDatabaseHas("users", db.Values{"id": worker.ID, "active": false})
}

func TestAccountResetAndHistoricalWork(t *testing.T) {
	c := tests.New(t)
	admin := createTenant(c, "first")
	p, q := project(admin, "Initial"), project(admin, "Corrected")
	worker := createUser(admin, "Casey", api.Staff)
	admin.PutJSON(membership(p, worker), nil).AssertNoContent()
	staff := signIn(c, "first", worker.Email)
	e := logTime(staff, p, "2026-02-28", 10)

	account := fmt.Sprintf("/api/users/%d", worker.ID)
	admin.PatchJSON(account, fields{"active": false}).AssertOK()
	staff.GetJSON("/api/me").AssertUnauthorized()
	admin.GetJSON(fmt.Sprintf("/api/projects/%d/members", p.ID)).AssertOK().AssertDontSee(worker.Email)
	admin.PatchJSON(entryPath(e.ID), fields{"project_id": q.ID}).AssertOK().AssertSee(q.Name)
	admin.PostJSON("/api/entries", fields{"user_id": worker.ID, "project_id": p.ID, "minutes": 10, "date": "2026-02-27"}).AssertNotFound()

	admin.PatchJSON(account, fields{"active": true, "password": "too-short"}).AssertUnprocessable()
	newPassword := "new password for test"
	admin.PatchJSON(account, fields{"active": true, "password": newPassword}).AssertOK().AssertDontSee(newPassword)
	login := fields{"tenant": "first", "email": worker.Email, "password": password}
	c.PostJSON("/api/sessions", login).AssertUnauthorized()
	login["password"] = newPassword
	session := c.PostJSON("/api/sessions", login).AssertCreated().JSON[api.Session]()
	renewed := c.WithToken(session.Token)
	renewed.GetJSON("/api/projects").AssertOK().AssertDontSee(p.Name)
	renewed.GetJSON(entryPath(e.ID)).AssertNotFound()
	admin.PatchJSON(account, fields{"password": "replacement password"}).AssertOK()
	renewed.GetJSON("/api/me").AssertUnauthorized()
}

func TestStorageAndSessionExpiry(t *testing.T) {
	c := tests.New(t)
	admin := createTenant(c, "one")
	user := admin.GetJSON("/api/me").AssertOK().JSON[api.Identity]().User
	cred := fields{"tenant": "one", "email": adminEmail, "password": password}
	session := c.PostJSON("/api/sessions", cred).AssertCreated().JSON[api.Session]()
	c.AssertDatabaseMissing("users", db.Values{"password": password})
	c.AssertDatabaseMissing("tokens", db.Values{"digest": session.Token})
	admin.PatchJSON(fmt.Sprintf("/api/users/%d", user.ID), fields{"email": "changed@example.com"}).AssertOK()
	c.WithToken(session.Token).GetJSON("/api/me").AssertUnauthorized()
	admin.GetJSON("/api/me").AssertUnauthorized()
}
