package models

import (
	"context"
	"slices"
	"strconv"

	"go.laravel.com/auth"
	"go.laravel.com/web"

	"timelog/internal/api"
)

type User struct {
	api.User
	TenantID int64  `json:"-"`
	Tenant   string `json:"tenant"`
	Password string `json:"-"`
	Digest   string `json:"-"`
}

func (u User) AuthIdentifier() string    { return strconv.FormatInt(u.ID, 10) }
func (u User) AuthPassword() string      { return u.Password }
func (u User) AuthRememberToken() string { return "" }

func CurrentUser(ctx context.Context) *User { return auth.User[User](ctx) }

func (u User) Identity() api.Identity {
	return api.Identity{Tenant: u.Tenant, User: u.User}
}

func RequireRole(roles ...string) web.Middleware {
	return web.MiddlewareFunc(func(r *web.Request, next web.Next) *web.Response {
		if err := auth.Authorize(r, func(_ context.Context, u *User) error {
			return auth.Allow(slices.Contains(roles, u.Role))
		}); err != nil {
			return web.Fail(err)
		}
		return next(r)
	})
}
