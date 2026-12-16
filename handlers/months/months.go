package months

import (
	"context"

	"go.laravel.com/db"
	"go.laravel.com/web"

	"timelog/actions"
	"timelog/internal/api"
	"timelog/internal/period"
	"timelog/models"
)

func Index(r *web.Request) *web.Response {
	rows, err := db.Select[api.Month](r, `select month,closed_by_id,closed_by,closed_at,entries,minutes
		from closed_months where tenant_id=? order by month desc`, models.CurrentUser(r).TenantID)
	if err != nil {
		return web.Fail(err)
	}
	return web.JSON(rows)
}

func Store(r *web.Request) *web.Response {
	month := r.PathValue("month")
	bounds, err := (period.Filter{Month: month}).Bounds()
	if err != nil {
		return web.Invalid("month", "Use a valid month in YYYY-MM format.")
	}
	closed, err := actions.Write(r, func(ctx context.Context, actor *models.User) (api.Month, error) {
		return actions.CloseMonth(ctx, actor, month, bounds)
	})
	if err != nil {
		return web.Fail(err)
	}
	return web.Created(closed)
}
