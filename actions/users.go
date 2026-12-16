package actions

import (
	"context"
	"net/http"
	"strings"

	"go.laravel.com/db"
	"go.laravel.com/hash"
	"go.laravel.com/validation"
	"go.laravel.com/validation/rule"
	"go.laravel.com/web"

	"timelog/internal/api"
	"timelog/models"
)

type NewUser struct {
	Name     string `json:"name"`
	Email    string `json:"email"`
	Role     string `json:"role"`
	Password string `json:"password"`
}

func (f *NewUser) Rules() validation.Rules {
	return validation.For(f,
		rule.Field(&f.Name, rule.Required, rule.Max(120), rule.Regex(`^[^\p{Cc}]+$`)),
		rule.Field(&f.Email, rule.Required, rule.Email, rule.Max(254)),
		rule.Field(&f.Role, rule.Required, rule.In(api.Admin, api.Staff, api.Reporting)),
		rule.Field(&f.Password, rule.Required, rule.Min(12), hash.Password),
	)
}

func CreateUser(ctx context.Context, tenantID int64, f NewUser, passwordHash string) (api.User, error) {
	user, err := db.SelectOne[api.User](ctx, `insert into users
		(tenant_id, name, email, role, password) values (?, ?, ?, ?, ?)
		returning id, name, email, role, active`,
		tenantID, f.Name, strings.ToLower(f.Email), f.Role, passwordHash)
	return user, userError(err)
}

type EditUser struct {
	Name     validation.Sometimes[string] `json:"name"`
	Email    validation.Sometimes[string] `json:"email"`
	Role     validation.Sometimes[string] `json:"role"`
	Active   validation.Sometimes[bool]   `json:"active"`
	Password validation.Sometimes[string] `json:"password"`
}

func (f *EditUser) Rules() validation.Rules {
	return validation.For(f,
		rule.Field(&f.Name, rule.Required, rule.Max(120), rule.Regex(`^[^\p{Cc}]+$`)),
		rule.Field(&f.Email, rule.Required, rule.Email, rule.Max(254)),
		rule.Field(&f.Role, rule.Required, rule.In(api.Admin, api.Staff, api.Reporting)),
		rule.Field(&f.Password, rule.Required, rule.Min(12), hash.Password),
	)
}

func UpdateUser(ctx context.Context, actor *models.User, id int64, f EditUser, passwordHash string) (api.User, error) {
	u, err := db.SelectOne[api.User](ctx, `select id, name, email, role, active from users
		where tenant_id=? and id=?`, actor.TenantID, id)
	if err != nil {
		return u, err
	}
	before := u
	if f.Name.Present {
		u.Name = f.Name.Value
	}
	if f.Email.Present {
		u.Email = strings.ToLower(f.Email.Value)
	}
	if f.Role.Present {
		u.Role = f.Role.Value
	}
	if f.Active.Present {
		u.Active = f.Active.Value
	}

	if before.Role == api.Admin && before.Active && (u.Role != api.Admin || !u.Active) {
		others, err := db.SelectOne[int64](ctx, `select count(*) from users
			where tenant_id=? and id<>? and role='admin' and active`, actor.TenantID, id)
		if err != nil {
			return u, err
		}
		if others == 0 {
			return u, web.Errorf(http.StatusConflict, "A tenant must have an active admin.")
		}
	}
	_, err = db.Exec(ctx, `update users set name=?, email=?, role=?, active=?,
		password=coalesce(nullif(?, ''), password) where tenant_id=? and id=?`,
		u.Name, u.Email, u.Role, u.Active, passwordHash, actor.TenantID, id)
	if err != nil {
		return u, userError(err)
	}
	if u.Role != before.Role || !u.Active || u.Email != before.Email || passwordHash != "" {
		if _, err = db.Exec(ctx, "delete from tokens where tenant_id=? and user_id=?", actor.TenantID, id); err != nil {
			return u, err
		}
	}
	if u.Role == api.Reporting || !u.Active {
		_, err = db.Exec(ctx, "delete from assignments where tenant_id=? and user_id=?", actor.TenantID, id)
	}
	return u, err
}

func userError(err error) error {
	if db.IsUniqueViolation(err) {
		return web.Errorf(http.StatusConflict, "That email is already in use in this tenant.")
	}
	return err
}
