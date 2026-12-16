package cli

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"strconv"
	"strings"
	"text/tabwriter"
	"time"
	"unicode"

	"github.com/spf13/cobra"
)

type app struct {
	ctx         context.Context
	in          io.Reader
	out, errOut io.Writer
	profile     string
	json        bool
	session     credentials
	file        string
	client      *http.Client
}

func Run(ctx context.Context, args []string, in io.Reader, out, errOut io.Writer) error {
	a := &app{ctx: ctx, in: in, out: out, errOut: errOut, client: &http.Client{
		Timeout:       5 * time.Minute,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}}
	cmd := a.root()
	cmd.SetIn(in)
	cmd.SetOut(out)
	cmd.SetErr(errOut)
	cmd.SetArgs(args)
	return cmd.ExecuteContext(ctx)
}

func (a *app) root() *cobra.Command {
	root := &cobra.Command{
		Use: "timelog", Short: "Track project time and export team reports",
		Long:         "Timelog  /  Project time, comments and monthly reports",
		SilenceUsage: true, SilenceErrors: true,
		Example: `  timelog login --tenant acme --email sam@example.com
  timelog projects
  timelog log --project 3 --duration 1h30m --description "Client workshop"
  timelog entries --week 2026-12-16
  timelog export --month 2026-12 --out december.csv`,
		CompletionOptions: cobra.CompletionOptions{DisableDefaultCmd: true},
	}
	root.PersistentFlags().StringVar(&a.profile, "profile", env("TIMELOG_PROFILE", "default"), "named login to use")
	root.PersistentFlags().BoolVar(&a.json, "json", false, "print machine-readable JSON")
	root.AddGroup(&cobra.Group{ID: "time", Title: "Time tracking:"},
		&cobra.Group{ID: "team", Title: "Team and reports:"}, &cobra.Group{ID: "account", Title: "Account:"})
	add := func(group string, commands ...*cobra.Command) {
		for _, cmd := range commands {
			cmd.GroupID = group
			root.AddCommand(cmd)
		}
	}
	add("time", a.logCommand("log"), a.entriesCommand(), a.commentsCommand())
	add("team", a.projectsCommand(), a.usersCommand(), a.monthsCommand(), a.exportCommand())
	add("account", a.loginCommand(), a.whoCommand(), a.logoutCommand())
	return root
}

func env(key, fallback string) string {
	if value := os.Getenv(key); value != "" {
		return value
	}
	return fallback
}

func command(use, short string, argc int, run func(*cobra.Command, []string) error) *cobra.Command {
	return &cobra.Command{Use: use, Short: short, Args: cobra.ExactArgs(argc), RunE: run}
}

func id(value string) (int64, error) {
	n, err := strconv.ParseInt(value, 10, 64)
	if err != nil || n <= 0 {
		return 0, fmt.Errorf("expected a positive numeric ID, got %q", value)
	}
	return n, nil
}

func (a *app) printJSON(v any) error {
	encoder := json.NewEncoder(a.out)
	encoder.SetEscapeHTML(false)
	return encoder.Encode(v)
}

func (a *app) message(s string) error {
	if a.json {
		return a.printJSON(map[string]string{"message": s})
	}
	_, err := fmt.Fprintln(a.out, s)
	return err
}

func (a *app) table(headers []string, rows [][]string, empty string) error {
	if len(rows) == 0 {
		return a.message(empty)
	}
	w := tabwriter.NewWriter(a.out, 0, 4, 3, ' ', 0)
	fmt.Fprintln(w, strings.Join(headers, "\t"))
	for _, row := range rows {
		fmt.Fprintln(w, strings.Join(row, "\t"))
	}
	return w.Flush()
}

// Never print terminal control sequences from user-provided names or notes.
func clean(s string) string {
	return strings.Map(func(r rune) rune {
		if unicode.IsControl(r) || unicode.In(r, unicode.Cf) {
			return ' '
		}
		return r
	}, s)
}

func brief(s string, limit int) string {
	runes := []rune(clean(s))
	if len(runes) > limit {
		return string(runes[:limit-1]) + "…"
	}
	return string(runes)
}

func number(n int64) string { return strconv.FormatInt(n, 10) }
func duration(minutes int64) string {
	if minutes < 60 {
		return fmt.Sprintf("%dm", minutes)
	}
	if minutes%60 == 0 {
		return fmt.Sprintf("%dh", minutes/60)
	}
	return fmt.Sprintf("%dh%02dm", minutes/60, minutes%60)
}

func (a *app) confirm(yes bool, prompt string) error {
	if yes {
		return nil
	}
	fmt.Fprint(a.errOut, prompt, " [y/N] ")
	var answer string
	_, err := fmt.Fscanln(a.in, &answer)
	if err != nil || (!strings.EqualFold(answer, "y") && !strings.EqualFold(answer, "yes")) {
		return errors.New("cancelled")
	}
	return nil
}
