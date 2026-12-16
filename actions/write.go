package actions

import (
	"context"
	"net/http"

	"go.laravel.com/date"
	"go.laravel.com/db"
	"go.laravel.com/web"

	"timelog/models"
)

// Serialize changes for one tenant. PostgreSQL locks this row, while
// Laravel's SQLite driver begins an immediate transaction. Recheck access
// after waiting so a concurrent revocation or month close takes effect.
func LockTenant(ctx context.Context, tenantID int64) error {
	_, err := db.Table("tenants").WhereEq("id", tenantID).LockForUpdate().Value[int64](ctx, "id")
	return err
}

func Write[T any](ctx context.Context, change func(context.Context, *models.User) (T, error)) (T, error) {
	actor := models.CurrentUser(ctx)
	return db.TransactionValue(ctx, func(tx context.Context) (T, error) {
		var zero T
		if err := LockTenant(tx, actor.TenantID); err != nil {
			return zero, err
		}
		valid, err := db.SelectOne[bool](tx, `select exists (
			select 1 from tokens t join users u on u.tenant_id=t.tenant_id and u.id=t.user_id
			where t.tenant_id=? and t.user_id=? and t.digest=? and t.expires_at>?
			and u.active and u.role=?)`, actor.TenantID, actor.ID, actor.Digest, date.Now(tx), actor.Role)
		if err != nil {
			return zero, err
		}
		if !valid {
			return zero, web.Errorf(http.StatusUnauthorized, "Session changed. Please sign in again.")
		}
		return change(tx, actor)
	})
}
