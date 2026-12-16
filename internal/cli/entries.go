package cli

import (
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/spf13/cobra"

	"timelog/internal/api"
)

func (a *app) entriesCommand() *cobra.Command {
	cmd := a.listEntries("entries")
	cmd.Short = "List, inspect and edit time entries"
	cmd.AddCommand(a.listEntries("list"), a.logCommand("add"), a.logCommand("edit ENTRY"))
	cmd.AddCommand(command("show ENTRY", "Show a time entry and its comments", 1, func(cmd *cobra.Command, args []string) error {
		entry, err := id(args[0])
		if err != nil {
			return err
		}
		var e api.Entry
		if err := a.call("GET", "/entries/"+number(entry), nil, &e); err != nil {
			return err
		}
		return a.showEntry(e)
	}))
	cmd.AddCommand(a.commentForm(false), a.deleteCommand("entries", "entry"))
	return cmd
}

func (a *app) listEntries(use string) *cobra.Command {
	var f filters
	cmd := command(use, "List visible entries and total time", 0, func(cmd *cobra.Command, args []string) error {
		query, err := f.query(cmd, false)
		if err != nil {
			return err
		}
		var entries []api.Entry
		if err := a.call("GET", "/entries"+query, nil, &entries); err != nil {
			return err
		}
		if a.json {
			return a.printJSON(entries)
		}
		var rows [][]string
		var total int64
		for _, e := range entries {
			state := "Open"
			if e.Closed {
				state = "Closed"
			}
			total += int64(e.Minutes)
			rows = append(rows, []string{number(e.ID), e.Date, duration(int64(e.Minutes)), brief(e.Project, 26), brief(e.User, 20), state, brief(e.Description, 44)})
		}
		if err := a.table([]string{"ID", "DATE", "TIME", "PROJECT", "USER", "STATUS", "DESCRIPTION"}, rows, "No time entries found."); err != nil {
			return err
		}
		if len(rows) > 0 {
			_, err = fmt.Fprintf(a.out, "\nTotal  %s  ·  %d %s\n", duration(total), len(rows), plural(len(rows), "entry", "entries"))
		}
		return err
	})
	f.flags(cmd)
	return cmd
}

func plural(n int, one, many string) string {
	if n == 1 {
		return one
	}
	return many
}

func parseDuration(value string) (int, error) {
	const message = "duration must be 1 to 1440 whole minutes, e.g. 90, 45m or 1h30m"
	if n, err := strconv.Atoi(value); err == nil {
		if n >= 1 && n <= 1440 {
			return n, nil
		}
		return 0, errors.New(message)
	}
	d, err := time.ParseDuration(value)
	if err != nil || d < time.Minute || d > 24*time.Hour || d%time.Minute != 0 {
		return 0, errors.New(message)
	}
	return int(d / time.Minute), nil
}

func (a *app) logCommand(use string) *cobra.Command {
	edit := strings.HasPrefix(use, "edit")
	var project, user int64
	var day, spent, description, comment string
	short, argc := "Log time on a project", 0
	defaultDay := time.Now().Format(time.DateOnly)
	if edit {
		short, argc, defaultDay = "Update selected fields of an open entry", 1, ""
	}
	cmd := command(use, short, argc, func(cmd *cobra.Command, args []string) error {
		method, path := "POST", "/entries"
		if edit {
			eid, err := id(args[0])
			if err != nil {
				return err
			}
			method, path = "PATCH", "/entries/"+number(eid)
		}
		changed := cmd.Flags().Changed
		body := map[string]any{}
		if changed("project") {
			if project <= 0 {
				return errors.New("project ID must be positive")
			}
			body["project_id"] = project
		}
		if changed("user") {
			if user <= 0 {
				return errors.New("user ID must be positive")
			}
			body["user_id"] = user
		}
		if changed("duration") {
			minutes, err := parseDuration(spent)
			if err != nil {
				return err
			}
			body["minutes"] = minutes
		}
		if !edit || changed("date") {
			if _, err := time.Parse(time.DateOnly, day); err != nil {
				return errors.New("use a valid date in YYYY-MM-DD format")
			}
			body["date"] = day
		}
		if changed("description") {
			body["description"] = description
		}
		if !edit && comment != "" {
			body["comment"] = comment
		}
		if len(body) == 0 {
			return errors.New("choose a field to change, see entries edit --help")
		}
		var e api.Entry
		if err := a.call(method, path, body, &e); err != nil {
			return err
		}
		return a.showEntry(e)
	})
	cmd.Flags().Int64VarP(&project, "project", "p", 0, "project ID")
	cmd.Flags().Int64Var(&user, "user", 0, "log on behalf of this user ID (admin)")
	cmd.Flags().StringVar(&day, "date", defaultDay, "work date in YYYY-MM-DD format")
	cmd.Flags().StringVarP(&spent, "duration", "d", "", "whole minutes or a duration such as 1h30m")
	cmd.Flags().StringVar(&description, "description", "", "work description")
	if !edit {
		cmd.Flags().StringVar(&comment, "comment", "", "add an initial comment")
		cmd.MarkFlagRequired("duration")
		cmd.MarkFlagRequired("project")
		cmd.Example = `  timelog log -p 3 -d 1h30m --description "Prototype" --comment "Ready for review"`
	}
	return cmd
}

func (a *app) showEntry(e api.Entry) error {
	if a.json {
		return a.printJSON(e)
	}
	state := "Open"
	if e.Closed {
		state = "Closed"
	}
	var b strings.Builder
	fmt.Fprintf(&b, "Entry #%d  ·  %s  ·  %s  ·  %s\n", e.ID, e.Date, duration(int64(e.Minutes)), state)
	fmt.Fprintf(&b, "Project  %s (#%d)\nUser     %s (#%d)\n", clean(e.Project), e.ProjectID, clean(e.User), e.UserID)
	if e.Description != "" {
		fmt.Fprintln(&b, "Work    ", clean(e.Description))
	}
	if len(e.Comments) > 0 {
		fmt.Fprintln(&b, "\nComments")
		for _, c := range e.Comments {
			fmt.Fprintf(&b, "  #%d  %s  ·  %s\n       %s\n", c.ID, clean(c.Author), c.CreatedAt.Local().Format("2006-01-02 15:04"), clean(c.Text))
		}
	}
	_, err := fmt.Fprint(a.out, b.String())
	return err
}

func (a *app) commentsCommand() *cobra.Command {
	cmd := &cobra.Command{Use: "comments", Short: "Add, edit or remove comments on entries"}
	add := a.commentForm(false)
	add.Use = "add ENTRY"
	cmd.AddCommand(add, a.commentForm(true), a.deleteCommand("comments", "comment"))
	return cmd
}

func (a *app) commentForm(edit bool) *cobra.Command {
	var text string
	use, short := "comment ENTRY", "Add a comment to an entry"
	if edit {
		use, short = "edit COMMENT", "Edit a comment by its comment ID"
	}
	cmd := command(use, short, 1, func(cmd *cobra.Command, args []string) error {
		target, err := id(args[0])
		if err != nil {
			return err
		}
		method, path := "POST", "/entries/"+number(target)+"/comments"
		if edit {
			method, path = "PATCH", "/comments/"+number(target)
		}
		var note api.Comment
		if err := a.call(method, path, map[string]string{"text": text}, &note); err != nil {
			return err
		}
		if a.json {
			return a.printJSON(note)
		}
		return a.message(fmt.Sprintf("Comment #%d  ·  Entry #%d  ·  %s\n%s", note.ID, note.EntryID, clean(note.Author), clean(note.Text)))
	})
	cmd.Flags().StringVarP(&text, "text", "t", "", "comment text")
	cmd.MarkFlagRequired("text")
	return cmd
}

func (a *app) deleteCommand(resource, noun string) *cobra.Command {
	var yes bool
	cmd := command("delete "+strings.ToUpper(noun), "Delete an open "+noun+" (admin)", 1, func(cmd *cobra.Command, args []string) error {
		n, err := id(args[0])
		if err != nil {
			return err
		}
		prompt := fmt.Sprintf("Delete %s #%d?", noun, n)
		if noun == "entry" {
			prompt = fmt.Sprintf("Delete entry #%d and all its comments?", n)
		}
		if err := a.confirm(yes, prompt); err != nil {
			return err
		}
		if err := a.call("DELETE", "/"+resource+"/"+number(n), nil, nil); err != nil {
			return err
		}
		return a.message(fmt.Sprintf("Deleted %s #%d.", noun, n))
	})
	cmd.Flags().BoolVarP(&yes, "yes", "y", false, "skip confirmation")
	return cmd
}
