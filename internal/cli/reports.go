package cli

import (
	"errors"
	"fmt"
	"io"
	"mime"
	"net/url"
	"os"
	"path/filepath"
	"time"

	"github.com/spf13/cobra"

	"timelog/internal/api"
	"timelog/internal/period"
)

type filters struct {
	dates         period.Filter
	project, user int64
}

func (f *filters) flags(cmd *cobra.Command) {
	flags := cmd.Flags()
	flags.StringVar(&f.dates.Week, "week", "", "Monday–Sunday week containing YYYY-MM-DD")
	flags.StringVar(&f.dates.Month, "month", "", "calendar month YYYY-MM")
	flags.StringVar(&f.dates.From, "from", "", "first date YYYY-MM-DD, inclusive")
	flags.StringVar(&f.dates.To, "to", "", "last date YYYY-MM-DD, inclusive")
	flags.Int64VarP(&f.project, "project", "p", 0, "filter by project ID")
	flags.Int64Var(&f.user, "user", 0, "filter by user ID")
	cmd.MarkFlagsMutuallyExclusive("week", "month", "from")
	cmd.MarkFlagsMutuallyExclusive("week", "month", "to")
	cmd.MarkFlagsRequiredTogether("from", "to")
}

func (f filters) query(cmd *cobra.Command, required bool) (string, error) {
	q := url.Values{}
	changed := cmd.Flags().Changed
	if required || changed("week") || changed("month") || changed("from") || changed("to") {
		if _, err := f.dates.Bounds(); err != nil {
			return "", err
		}
		for key, value := range map[string]string{"week": f.dates.Week, "month": f.dates.Month, "from": f.dates.From, "to": f.dates.To} {
			if value != "" {
				q.Set(key, value)
			}
		}
	}
	if (changed("project") && f.project <= 0) || (changed("user") && f.user <= 0) {
		return "", errors.New("project and user IDs must be positive")
	}
	if f.project != 0 {
		q.Set("project_id", number(f.project))
	}
	if f.user != 0 {
		q.Set("user_id", number(f.user))
	}
	if len(q) == 0 {
		return "", nil
	}
	return "?" + q.Encode(), nil
}

func (a *app) exportCommand() *cobra.Command {
	var f filters
	var dest string
	var force bool
	cmd := command("export", "Download a week, month or inclusive date range as CSV", 0, func(cmd *cobra.Command, args []string) error {
		if a.json {
			return errors.New("export writes CSV, use entries --json for JSON")
		}
		query, err := f.query(cmd, true)
		if err != nil {
			return err
		}
		res, err := a.request("GET", "/export.csv"+query, nil)
		if err != nil {
			return err
		}
		defer res.Body.Close()
		kind, _, _ := mime.ParseMediaType(res.Header.Get("Content-Type"))
		if kind != "text/csv" {
			return fmt.Errorf("expected CSV from the API, received %q", kind)
		}
		if dest == "-" {
			_, err = io.Copy(a.out, res.Body)
			return err
		}
		if err := saveCSV(dest, res.Body, force); err != nil {
			return err
		}
		_, err = fmt.Fprintln(a.errOut, "Saved", clean(dest))
		return err
	})
	f.flags(cmd)
	cmd.Flags().StringVarP(&dest, "out", "o", "-", "output file, or - for standard output")
	cmd.Flags().BoolVar(&force, "force", false, "replace an existing output file")
	cmd.Example = `  timelog export --week 2026-12-16
  timelog export --month 2026-12 --out december.csv
  timelog export --from 2026-11-15 --to 2026-12-14 --out payroll.csv`
	return cmd
}

// Publish a complete file only after a successful download. A hard link
// provides exclusive creation without a check-then-rename race.
func saveCSV(path string, body io.Reader, force bool) error {
	tmp, err := os.CreateTemp(filepath.Dir(path), ".timelog-*.csv")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name())
	_, copyErr := io.Copy(tmp, body)
	closeErr := tmp.Close()
	if copyErr != nil {
		return copyErr
	}
	if closeErr != nil {
		return closeErr
	}
	if force {
		return os.Rename(tmp.Name(), path)
	}
	err = os.Link(tmp.Name(), path)
	if errors.Is(err, os.ErrExist) {
		return fmt.Errorf("%q already exists, choose another file or use --force", path)
	}
	return err
}

func (a *app) monthsCommand() *cobra.Command {
	list := func(*cobra.Command, []string) error {
		var months []api.Month
		if err := a.call("GET", "/closed-months", nil, &months); err != nil {
			return err
		}
		if a.json {
			return a.printJSON(months)
		}
		var rows [][]string
		for _, m := range months {
			rows = append(rows, []string{m.Month, number(m.Entries), duration(m.Minutes), clean(m.ClosedBy), m.ClosedAt.Local().Format(time.DateTime)})
		}
		return a.table([]string{"MONTH", "ENTRIES", "TOTAL", "CLOSED BY", "CLOSED AT"}, rows, "No months have been closed.")
	}
	cmd := command("months", "Review closed months or permanently close a month", 0, list)
	var yes bool
	closeCmd := command("close YYYY-MM", "Permanently lock the month's entries and comments for everyone", 1, func(cmd *cobra.Command, args []string) error {
		month := args[0]
		if _, err := (period.Filter{Month: month}).Bounds(); err != nil {
			return err
		}
		if !yes {
			var me api.Identity
			if err := a.call("GET", "/me", nil, &me); err != nil {
				return err
			}
			if me.User.Role != api.Admin {
				return errors.New("only admins can close months")
			}
			prompt := fmt.Sprintf("Permanently lock all entries and comments in %s for %s, including admins?", month, clean(me.Tenant))
			if err := a.confirm(false, prompt); err != nil {
				return err
			}
		}
		var m api.Month
		if err := a.call("PUT", "/closed-months/"+month, nil, &m); err != nil {
			return err
		}
		if a.json {
			return a.printJSON(m)
		}
		return a.message(fmt.Sprintf("Closed %s  ·  %d %s  ·  %s", m.Month, m.Entries, plural(int(m.Entries), "entry", "entries"), duration(m.Minutes)))
	})
	closeCmd.Flags().BoolVarP(&yes, "yes", "y", false, "skip confirmation")
	cmd.AddCommand(command("list", "List closed months", 0, list), closeCmd)
	return cmd
}
