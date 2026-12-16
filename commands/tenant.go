package commands

import (
	"context"
	"flag"
	"fmt"
	"os"
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"

	"go.laravel.com/console"
	"go.laravel.com/db"
	"go.laravel.com/hash"
	"go.laravel.com/validation"

	"timelog/actions"
	"timelog/internal/api"
	"timelog/internal/secret"
)

type CreateTenant struct {
	slug, name, admin, email string
	stdin                    bool
}

func (*CreateTenant) Name() string        { return "tenant:create" }
func (*CreateTenant) Description() string { return "Create a tenant and its first administrator" }

func (cmd *CreateTenant) Flags(f *flag.FlagSet) {
	f.StringVar(&cmd.slug, "slug", "", "Tenant login slug, e.g. acme")
	f.StringVar(&cmd.name, "name", "", "Organization name")
	f.StringVar(&cmd.admin, "admin", "", "First admin's name")
	f.StringVar(&cmd.email, "email", "", "First admin's email")
	f.BoolVar(&cmd.stdin, "password-stdin", false, "Read the admin password from standard input")
}

var slugPattern = regexp.MustCompile(`^[a-z0-9]+(-[a-z0-9]+)*$`)

func (cmd *CreateTenant) Run(ctx context.Context, c *console.Console) error {
	slug := strings.ToLower(strings.TrimSpace(cmd.slug))
	name := strings.TrimSpace(cmd.name)
	if len(slug) > 50 || !slugPattern.MatchString(slug) {
		return fmt.Errorf("supply --slug with up to 50 letters, digits or separating hyphens")
	}
	if name == "" || utf8.RuneCountInString(name) > 120 || strings.IndexFunc(name, unicode.IsControl) >= 0 {
		return fmt.Errorf("supply --name with 1 to 120 printable characters")
	}
	form := actions.NewUser{
		Name: strings.TrimSpace(cmd.admin), Email: strings.TrimSpace(cmd.email), Role: api.Admin,
	}
	var err error
	if cmd.stdin {
		form.Password, err = secret.ReadLine(os.Stdin)
	} else if c.Input == nil {
		return fmt.Errorf("use an interactive terminal or pipe the admin password with --password-stdin")
	} else {
		form.Password, err = c.Secret(ctx, "Admin password (at least 12 characters)", console.Required())
	}
	if err != nil {
		return err
	}
	invalid, err := validation.Validate(ctx, &form)
	if err != nil {
		return err
	}
	if len(invalid) > 0 {
		return fmt.Errorf("%s", invalid[0].Messages[0])
	}

	hashed, err := hash.Make(ctx, form.Password)
	if err != nil {
		return err
	}
	err = db.Transaction(ctx, func(tx context.Context) error {
		id, err := db.SelectOne[int64](tx,
			"insert into tenants (slug, name) values (?, ?) returning id", slug, name)
		if db.IsUniqueViolation(err) {
			return fmt.Errorf("tenant %q already exists", slug)
		}
		if err != nil {
			return err
		}
		_, err = actions.CreateUser(tx, id, form, hashed)
		return err
	})
	if err != nil {
		return err
	}
	c.Successf("Created %s. Sign in with timelog login --tenant %s --email %s", name, slug, form.Email)
	return nil
}
