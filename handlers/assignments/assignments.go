package assignments

import (
	"context"
	"net/http"

	"go.laravel.com/db"
	"go.laravel.com/web"

	"timelog/actions"
	"timelog/internal/api"
	"timelog/models"
)

func Index(r *web.Request) *web.Response {
	pid, err := r.PathInt("project")
	if err != nil {
		return web.Fail(err)
	}
	tenant := models.CurrentUser(r).TenantID
	if err := findProject(r, tenant, pid); err != nil {
		return web.Fail(err)
	}
	rows, err := db.Select[api.User](r, `select u.id, u.name, u.email, u.role, u.active
		from assignments a join users u on u.tenant_id=a.tenant_id and u.id=a.user_id
		where a.tenant_id=? and a.project_id=? order by u.name,u.id`, tenant, pid)
	if err != nil {
		return web.Fail(err)
	}
	return web.JSON(rows)
}

func findProject(ctx context.Context, tenant, pid int64) error {
	_, err := db.SelectOne[int64](ctx, "select id from projects where tenant_id=? and id=?", tenant, pid)
	return err
}

func Store(r *web.Request) *web.Response   { return change(r, true) }
func Destroy(r *web.Request) *web.Response { return change(r, false) }

func change(r *web.Request, assign bool) *web.Response {
	pid, err := r.PathInt("project")
	if err != nil {
		return web.Fail(err)
	}
	uid, err := r.PathInt("user")
	if err != nil {
		return web.Fail(err)
	}
	_, err = actions.Write(r, func(ctx context.Context, actor *models.User) (struct{}, error) {
		var empty struct{}
		if err := findProject(ctx, actor.TenantID, pid); err != nil {
			return empty, err
		}
		user, err := db.SelectOne[api.User](ctx, "select id,role,active from users where tenant_id=? and id=?", actor.TenantID, uid)
		if err != nil {
			return empty, err
		}
		if assign && (!user.Active || user.Role == api.Reporting) {
			return empty, web.Errorf(http.StatusUnprocessableEntity, "Only active staff and admins can be assigned.")
		}
		query := "delete from assignments where tenant_id=? and project_id=? and user_id=?"
		if assign {
			query = "insert into assignments (tenant_id,project_id,user_id) values (?,?,?) on conflict do nothing"
		}
		_, err = db.Exec(ctx, query, actor.TenantID, pid, uid)
		return empty, err
	})
	if err != nil {
		return web.Fail(err)
	}
	return web.NoContent()
}
