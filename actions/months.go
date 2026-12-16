package actions

import (
	"context"
	"net/http"

	"go.laravel.com/date"
	"go.laravel.com/db"
	"go.laravel.com/web"

	"timelog/internal/api"
	"timelog/internal/period"
	"timelog/models"
)

func CloseMonth(ctx context.Context, actor *models.User, month string, bounds period.Range) (api.Month, error) {
	closed, err := db.SelectOne[api.Month](ctx, `insert into closed_months
		(tenant_id,month,closed_by_id,closed_by,closed_at,entries,minutes)
		select ?,?,?,?,?,count(*),coalesce(sum(minutes),0)
		from entries where tenant_id=? and work_date between ? and ?
		returning month,closed_by_id,closed_by,closed_at,entries,minutes`,
		actor.TenantID, month, actor.ID, actor.Name, date.Now(ctx).UTC(), actor.TenantID, bounds.From, bounds.To)
	if db.IsUniqueViolation(err) {
		return closed, web.Errorf(http.StatusConflict, "Month %s is already closed.", month)
	}
	if err != nil {
		return closed, err
	}

	// Capture display values in the same transaction as the lock. Future
	// changes to users and projects must not rewrite a closed report.
	_, err = db.Exec(ctx, `update entries as e set
		closed_project=(select name from projects where tenant_id=e.tenant_id and id=e.project_id),
		closed_user=(select name from users where tenant_id=e.tenant_id and id=e.user_id),
		closed_email=(select email from users where tenant_id=e.tenant_id and id=e.user_id)
		where e.tenant_id=? and e.work_date between ? and ?`, actor.TenantID, bounds.From, bounds.To)
	if err != nil {
		return closed, err
	}
	_, err = db.Exec(ctx, `update comments as c set
		closed_author=(select name from users where tenant_id=c.tenant_id and id=c.author_id)
		where c.tenant_id=? and c.entry_id in (select id from entries
		where tenant_id=? and work_date between ? and ?)`, actor.TenantID, actor.TenantID, bounds.From, bounds.To)
	return closed, err
}
