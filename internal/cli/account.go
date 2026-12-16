package cli

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"

	"github.com/spf13/cobra"
	"golang.org/x/term"

	"timelog/internal/api"
	"timelog/internal/secret"
)

type credentials struct {
	Server string `json:"server"`
	Token  string `json:"token"`
}

var profileName = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$`)

func (a *app) prepare(login bool) error {
	if !profileName.MatchString(a.profile) {
		return errors.New("profile must be 1–64 letters, numbers, underscores or hyphens and start with a letter or number")
	}
	dir := os.Getenv("TIMELOG_CONFIG_DIR")
	if dir == "" {
		base, err := os.UserConfigDir()
		if err != nil {
			return err
		}
		dir = filepath.Join(base, "timelog")
	}
	a.file = filepath.Join(dir, a.profile+".json")
	if login {
		return os.MkdirAll(dir, 0700)
	}
	info, err := os.Lstat(a.file)
	if errors.Is(err, os.ErrNotExist) {
		return fmt.Errorf("no login for profile %q, run timelog login --help", a.profile)
	}
	if err != nil {
		return err
	}
	if !info.Mode().IsRegular() {
		return errors.New("expected a regular file for the login profile")
	}
	body, err := os.ReadFile(a.file)
	if err != nil {
		return err
	}
	if err := json.Unmarshal(body, &a.session); err != nil || a.session.Token == "" {
		return errors.New("invalid profile, run timelog login again")
	}
	a.session.Server, err = serverURL(a.session.Server)
	return err
}

func (a *app) password(stdin bool) (string, error) {
	if stdin {
		return secret.ReadLine(a.in)
	}
	file, ok := a.in.(*os.File)
	if !ok || !term.IsTerminal(int(file.Fd())) {
		return "", errors.New("a terminal is required for a hidden password prompt, or use --password-stdin")
	}
	fmt.Fprint(a.errOut, "Password: ")
	buf, err := term.ReadPassword(int(file.Fd()))
	fmt.Fprintln(a.errOut)
	if err != nil {
		return "", err
	}
	if len(buf) == 0 {
		return "", errors.New("password cannot be empty")
	}
	return string(buf), nil
}

func (a *app) loginCommand() *cobra.Command {
	var tenant, email, server string
	var stdin bool
	cmd := command("login", "Save a login for a tenant", 0, func(cmd *cobra.Command, args []string) error {
		url, err := serverURL(server)
		if err != nil {
			return err
		}
		if err := a.prepare(true); err != nil {
			return err
		}
		password, err := a.password(stdin)
		if err != nil {
			return err
		}
		a.session = credentials{Server: url}
		var session api.Session
		err = a.call("POST", "/sessions", map[string]string{"tenant": tenant, "email": email, "password": password}, &session)
		if err != nil {
			return err
		}
		if session.Token == "" {
			return errors.New("server returned no token")
		}
		a.session.Token = session.Token
		if err := a.save(); err != nil {
			_ = a.call("DELETE", "/sessions/current", nil, nil)
			return fmt.Errorf("saving profile: %w", err)
		}
		return a.identity(session.Identity)
	})
	cmd.Flags().StringVar(&tenant, "tenant", "", "tenant login slug")
	cmd.Flags().StringVar(&email, "email", "", "your email address")
	cmd.Flags().StringVar(&server, "server", env("TIMELOG_URL", localURL), "API server origin")
	cmd.Flags().BoolVar(&stdin, "password-stdin", false, "read the password from standard input")
	cmd.MarkFlagRequired("tenant")
	cmd.MarkFlagRequired("email")
	return cmd
}

func (a *app) save() error {
	tmp, err := os.CreateTemp(filepath.Dir(a.file), ".login-*")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	writeErr := json.NewEncoder(tmp).Encode(a.session)
	closeErr := tmp.Close()
	if writeErr != nil {
		return writeErr
	}
	if closeErr != nil {
		return closeErr
	}
	return os.Rename(tmp.Name(), a.file)
}

func (a *app) identity(me api.Identity) error {
	if a.json {
		return a.printJSON(me)
	}
	return a.message(fmt.Sprintf("%s <%s>  ·  %s  ·  %s  ·  profile %s",
		clean(me.User.Name), clean(me.User.Email), clean(me.User.Role), clean(me.Tenant), a.profile))
}

func (a *app) whoCommand() *cobra.Command {
	return command("whoami", "Show the signed-in user, role and tenant", 0, func(cmd *cobra.Command, args []string) error {
		var me api.Identity
		if err := a.call("GET", "/me", nil, &me); err != nil {
			return err
		}
		return a.identity(me)
	})
}

func (a *app) logoutCommand() *cobra.Command {
	return command("logout", "Revoke the session and remove the saved login", 0, func(cmd *cobra.Command, args []string) error {
		err := a.call("DELETE", "/sessions/current", nil, nil)
		if e, ok := errors.AsType[*serverError](err); err != nil && (!ok || e.status != 401) {
			return err
		}
		if err := os.Remove(a.file); err != nil {
			return err
		}
		return a.message("Signed out of " + a.profile + ".")
	})
}
