package bootstrap

import (
	laravel "go.laravel.com"
	"go.laravel.com/db"
	"go.laravel.com/db/postgres"
	"go.laravel.com/db/sqlite"

	"timelog/commands"
	"timelog/database/migrations"
	"timelog/routes"
)

func Options() laravel.Options {
	return laravel.Options{
		Routes:     laravel.Routes{API: routes.API, Health: "/up"},
		Drivers:    []db.Driver{sqlite.Driver, postgres.Driver},
		Migrations: migrations.All,
		Commands:   []laravel.Command{&commands.CreateTenant{}},
	}
}
