package migrations

import (
	"context"

	"go.laravel.com/cache"
	"go.laravel.com/db"
	"go.laravel.com/schema"
)

var All = []db.Migration{
	{Name: "2026_12_16_000001_create_cache", Run: cache.CreateTables},
	{Name: "2026_12_16_000002_create_tenants", Run: tenants},
	{Name: "2026_12_16_000003_create_users", Run: users},
	{Name: "2026_12_16_000004_create_tokens", Run: tokens},
	{Name: "2026_12_16_000005_create_projects", Run: projects},
	{Name: "2026_12_16_000006_create_assignments", Run: assignments},
	{Name: "2026_12_16_000007_create_entries", Run: entries},
	{Name: "2026_12_16_000008_create_comments", Run: comments},
	{Name: "2026_12_16_000009_create_closed_months", Run: closedMonths},
}

func tenants(ctx context.Context) error {
	return schema.Create(ctx, "tenants", func(t *schema.Blueprint) {
		t.ID()
		t.String("slug").Length(50).Unique()
		t.String("name")
	})
}

// Every reference to a tenant-owned record includes its tenant, even when
// the record's numeric ID is globally unique.
func tenantRecord(t *schema.Blueprint) {
	t.ID()
	t.ForeignID("tenant_id").Constrained()
	t.Unique("tenant_id", "id")
}

func users(ctx context.Context) error {
	return schema.Create(ctx, "users", func(t *schema.Blueprint) {
		tenantRecord(t)
		t.String("name")
		t.String("email")
		t.Enum("role", "admin", "reporting", "staff")
		t.Boolean("active").Default(true)
		t.String("password")
		t.Unique("tenant_id", "email")
	})
}

func tokens(ctx context.Context) error {
	return schema.Create(ctx, "tokens", func(t *schema.Blueprint) {
		t.String("digest").Length(64).Primary()
		t.ForeignID("tenant_id")
		t.ForeignID("user_id")
		t.Timestamp("expires_at")
		t.Foreign("tenant_id", "user_id").References("users", "tenant_id", "id").CascadeOnDelete()
		t.Index("tenant_id", "user_id", "expires_at")
	})
}

func projects(ctx context.Context) error {
	return schema.Create(ctx, "projects", func(t *schema.Blueprint) {
		tenantRecord(t)
		t.String("name")
		t.Unique("tenant_id", "name")
	})
}

func assignments(ctx context.Context) error {
	return schema.Create(ctx, "assignments", func(t *schema.Blueprint) {
		t.ForeignID("tenant_id")
		t.ForeignID("project_id")
		t.ForeignID("user_id")
		t.Primary("tenant_id", "project_id", "user_id")
		t.Foreign("tenant_id", "project_id").References("projects", "tenant_id", "id")
		t.Foreign("tenant_id", "user_id").References("users", "tenant_id", "id")
		t.Index("tenant_id", "user_id")
	})
}

func entries(ctx context.Context) error {
	return schema.Create(ctx, "entries", func(t *schema.Blueprint) {
		tenantRecord(t)
		t.ForeignID("project_id")
		t.ForeignID("user_id")
		t.String("work_date").Length(10)
		t.Integer("minutes")
		t.Text("description")
		t.Timestamps()
		t.String("closed_project").Nullable()
		t.String("closed_user").Nullable()
		t.String("closed_email").Nullable()
		t.Foreign("tenant_id", "project_id").References("projects", "tenant_id", "id")
		t.Foreign("tenant_id", "user_id").References("users", "tenant_id", "id")
		t.Check("entries_minutes_check", "minutes between 1 and 1440")
		t.Index("tenant_id", "work_date", "id")
		t.Index("tenant_id", "user_id", "work_date")
	})
}

func comments(ctx context.Context) error {
	return schema.Create(ctx, "comments", func(t *schema.Blueprint) {
		tenantRecord(t)
		t.ForeignID("entry_id")
		t.ForeignID("author_id")
		t.Text("body")
		t.String("closed_author").Nullable()
		t.Timestamps()
		t.Foreign("tenant_id", "entry_id").References("entries", "tenant_id", "id").CascadeOnDelete()
		t.Foreign("tenant_id", "author_id").References("users", "tenant_id", "id")
		t.Index("tenant_id", "entry_id", "id")
	})
}

func closedMonths(ctx context.Context) error {
	return schema.Create(ctx, "closed_months", func(t *schema.Blueprint) {
		t.ForeignID("tenant_id")
		t.String("month").Length(7)
		t.ForeignID("closed_by_id")
		t.String("closed_by")
		t.Timestamp("closed_at")
		t.Integer("entries")
		t.BigInteger("minutes")
		t.Primary("tenant_id", "month")
		t.Foreign("tenant_id", "closed_by_id").References("users", "tenant_id", "id")
	})
}
