package projects

import (
	"context"
	"net/http"

	"go.laravel.com/db"
	"go.laravel.com/validation"
	"go.laravel.com/validation/rule"
	"go.laravel.com/web"

	"timelog/actions"
	"timelog/internal/api"
	"timelog/models"
)

func Index(r *web.Request) *web.Response {
	actor := models.CurrentUser(r)
	query := "select p.id, p.name from projects p where p.tenant_id=?"
	args := []any{actor.TenantID}
	if actor.Role == api.Staff {
		query += ` and exists (select 1 from assignments a
			where a.tenant_id=p.tenant_id and a.project_id=p.id and a.user_id=?)`
		args = append(args, actor.ID)
	}
	rows, err := db.Select[api.Project](r, query+" order by p.name, p.id", args...)
	if err != nil {
		return web.Fail(err)
	}
	return web.JSON(rows)
}

type form struct {
	Name string `json:"name"`
}

func (f *form) Rules() validation.Rules {
	return validation.For(f, rule.Field(&f.Name, rule.Required, rule.Max(160), rule.Regex(`^[^\p{Cc}]+$`)))
}

func Store(r *web.Request) *web.Response {
	f, err := r.Validate[form]()
	if err != nil {
		return web.Fail(err)
	}
	project, err := actions.Write(r, func(ctx context.Context, actor *models.User) (api.Project, error) {
		return db.SelectOne[api.Project](ctx, "insert into projects (tenant_id,name) values (?,?) returning id,name",
			actor.TenantID, f.Name)
	})
	if err != nil {
		return projectError(err)
	}
	return web.Created(project)
}

func Update(r *web.Request) *web.Response {
	id, err := r.PathInt("project")
	if err != nil {
		return web.Fail(err)
	}
	f, err := r.Validate[form]()
	if err != nil {
		return web.Fail(err)
	}
	project, err := actions.Write(r, func(ctx context.Context, actor *models.User) (api.Project, error) {
		return db.SelectOne[api.Project](ctx, "update projects set name=? where tenant_id=? and id=? returning id,name",
			f.Name, actor.TenantID, id)
	})
	if err != nil {
		return projectError(err)
	}
	return web.JSON(project)
}

func projectError(err error) *web.Response {
	if db.IsUniqueViolation(err) {
		return web.Abortf(http.StatusConflict, "A project with this name already exists.")
	}
	return web.Fail(err)
}
