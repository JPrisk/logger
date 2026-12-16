package users

import (
	"context"
	"net/http"

	"go.laravel.com/db"
	"go.laravel.com/hash"
	"go.laravel.com/web"

	"timelog/actions"
	"timelog/internal/api"
	"timelog/models"
)

func Index(r *web.Request) *web.Response {
	rows, err := db.Select[api.User](r, `select id, name, email, role, active
		from users where tenant_id=? order by name, id`, models.CurrentUser(r).TenantID)
	if err != nil {
		return web.Fail(err)
	}
	return web.JSON(rows)
}

func Store(r *web.Request) *web.Response {
	f, err := r.Validate[actions.NewUser]()
	if err != nil {
		return web.Fail(err)
	}
	hashed, err := hash.Make(r, f.Password)
	if err != nil {
		return web.Fail(err)
	}
	user, err := actions.Write(r, func(ctx context.Context, actor *models.User) (api.User, error) {
		return actions.CreateUser(ctx, actor.TenantID, f, hashed)
	})
	if err != nil {
		return web.Fail(err)
	}
	return web.Created(user)
}

func Update(r *web.Request) *web.Response {
	id, err := r.PathInt("user")
	if err != nil {
		return web.Fail(err)
	}
	f, err := r.Validate[actions.EditUser]()
	if err != nil {
		return web.Fail(err)
	}
	if !f.Name.Present && !f.Email.Present && !f.Role.Present && !f.Active.Present && !f.Password.Present {
		return web.Abortf(http.StatusUnprocessableEntity, "Provide at least one field to update.")
	}
	var hashed string
	if f.Password.Present {
		hashed, err = hash.Make(r, f.Password.Value)
		if err != nil {
			return web.Fail(err)
		}
	}
	user, err := actions.Write(r, func(ctx context.Context, actor *models.User) (api.User, error) {
		return actions.UpdateUser(ctx, actor, id, f, hashed)
	})
	if err != nil {
		return web.Fail(err)
	}
	return web.JSON(user)
}
