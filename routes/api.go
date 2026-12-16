package routes

import (
	"go.laravel.com/auth"
	"go.laravel.com/config"
	"go.laravel.com/middleware"
	"go.laravel.com/routing"
	"go.laravel.com/web"

	"timelog/handlers/assignments"
	"timelog/handlers/comments"
	"timelog/handlers/entries"
	"timelog/handlers/exports"
	"timelog/handlers/months"
	"timelog/handlers/projects"
	"timelog/handlers/sessions"
	"timelog/handlers/users"
	"timelog/internal/api"
	"timelog/models"
)

func API(route *routing.Router, cfg *config.Config) {
	route = route.Middleware(web.MiddlewareFunc(func(r *web.Request, next web.Next) *web.Response {
		return next(r).WithHeader("Cache-Control", "no-store")
	}))
	route.Post("/sessions", sessions.Store).Middleware(middleware.ThrottlePerMinute(60))
	signed := route.Middleware(auth.Via(sessions.User))
	admin := signed.Middleware(models.RequireRole(api.Admin))
	reports := signed.Middleware(models.RequireRole(api.Admin, api.Reporting))
	writers := signed.Middleware(models.RequireRole(api.Admin, api.Staff))

	signed.Get("/me", sessions.Show)
	signed.Delete("/sessions/current", sessions.Destroy)
	reports.Get("/users", users.Index)
	admin.Post("/users", users.Store)
	admin.Patch("/users/{user}", users.Update)

	signed.Get("/projects", projects.Index)
	admin.Post("/projects", projects.Store)
	admin.Patch("/projects/{project}", projects.Update)
	reports.Get("/projects/{project}/members", assignments.Index)
	admin.Put("/projects/{project}/members/{user}", assignments.Store)
	admin.Delete("/projects/{project}/members/{user}", assignments.Destroy)

	signed.Get("/entries", entries.Index)
	signed.Get("/entries/{entry}", entries.Show)
	writers.Post("/entries", entries.Store)
	writers.Patch("/entries/{entry}", entries.Update)
	admin.Delete("/entries/{entry}", entries.Destroy)
	writers.Post("/entries/{entry}/comments", comments.Store)
	writers.Patch("/comments/{comment}", comments.Update)
	admin.Delete("/comments/{comment}", comments.Destroy)

	reports.Get("/closed-months", months.Index)
	admin.Put("/closed-months/{month}", months.Store)
	reports.Get("/export.csv", exports.Show)
}
