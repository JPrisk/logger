package cli

import (
	"errors"
	"fmt"

	"github.com/spf13/cobra"

	"timelog/internal/api"
)

func (a *app) usersCommand() *cobra.Command {
	list := func(*cobra.Command, []string) error { return a.showUsers("/users") }
	cmd := command("users", "List and manage tenant users", 0, list)
	cmd.AddCommand(command("list", "List tenant users", 0, list), a.userForm(false), a.userForm(true))
	return cmd
}

func (a *app) showUsers(path string) error {
	var users []api.User
	if err := a.call("GET", path, nil, &users); err != nil {
		return err
	}
	if a.json {
		return a.printJSON(users)
	}
	var rows [][]string
	for _, u := range users {
		status := "Active"
		if !u.Active {
			status = "Disabled"
		}
		rows = append(rows, []string{number(u.ID), clean(u.Name), clean(u.Email), clean(u.Role), status})
	}
	return a.table([]string{"ID", "NAME", "EMAIL", "ROLE", "STATUS"}, rows, "No users found.")
}

func (a *app) userForm(edit bool) *cobra.Command {
	var name, email, role string
	var active, stdin, reset bool
	use, short, argc := "add", "Create an account and set its password", 0
	if edit {
		use, short, argc = "edit USER", "Edit an account, reset its password or disable access", 1
	}
	cmd := command(use, short, argc, func(cmd *cobra.Command, args []string) error {
		path, method := "/users", "POST"
		if edit {
			user, err := id(args[0])
			if err != nil {
				return err
			}
			path, method = "/users/"+number(user), "PATCH"
		}
		payload := map[string]any{}
		for field, value := range map[string]string{"name": name, "email": email, "role": role} {
			if !edit || cmd.Flags().Changed(field) {
				payload[field] = value
			}
		}
		if edit && cmd.Flags().Changed("active") {
			payload["active"] = active
		}
		if !edit || reset || stdin {
			password, err := a.password(stdin)
			if err != nil {
				return err
			}
			payload["password"] = password
		}
		if len(payload) == 0 {
			return errors.New("choose a user field to change, see users edit --help")
		}
		var user api.User
		if err := a.call(method, path, payload, &user); err != nil {
			return err
		}
		if a.json {
			return a.printJSON(user)
		}
		return a.message(fmt.Sprintf("Saved user #%d  %s <%s>  ·  %s  ·  active=%t", user.ID, clean(user.Name), clean(user.Email), user.Role, user.Active))
	})
	cmd.Flags().StringVar(&name, "name", "", "display name")
	cmd.Flags().StringVar(&email, "email", "", "login email")
	cmd.Flags().StringVar(&role, "role", "", "admin, reporting or staff")
	cmd.Flags().BoolVar(&stdin, "password-stdin", false, "set a password from standard input (12+ characters)")
	if !edit {
		cmd.MarkFlagRequired("role")
		cmd.MarkFlagRequired("name")
		cmd.MarkFlagRequired("email")
	} else {
		cmd.Flags().BoolVar(&active, "active", true, "use --active=false to disable and revoke access")
		cmd.Flags().BoolVar(&reset, "reset-password", false, "prompt for a new password")
	}
	return cmd
}

func (a *app) projectsCommand() *cobra.Command {
	list := func(*cobra.Command, []string) error {
		var projects []api.Project
		if err := a.call("GET", "/projects", nil, &projects); err != nil {
			return err
		}
		if a.json {
			return a.printJSON(projects)
		}
		var rows [][]string
		for _, p := range projects {
			rows = append(rows, []string{number(p.ID), clean(p.Name)})
		}
		return a.table([]string{"ID", "PROJECT"}, rows, "No projects available.")
	}
	cmd := command("projects", "List projects and manage assignments", 0, list)
	cmd.AddCommand(command("list", "List visible projects", 0, list), a.projectForm(false), a.projectForm(true))
	cmd.AddCommand(command("members PROJECT", "List a project's assigned users", 1, func(cmd *cobra.Command, args []string) error {
		pid, err := id(args[0])
		if err != nil {
			return err
		}
		return a.showUsers("/projects/" + number(pid) + "/members")
	}))
	cmd.AddCommand(a.assignment(false), a.assignment(true))
	return cmd
}

func (a *app) projectForm(edit bool) *cobra.Command {
	var name string
	use, short, argc := "add", "Create a project", 0
	if edit {
		use, short, argc = "edit PROJECT", "Rename a project", 1
	}
	cmd := command(use, short, argc, func(cmd *cobra.Command, args []string) error {
		path, method := "/projects", "POST"
		if edit {
			pid, err := id(args[0])
			if err != nil {
				return err
			}
			path, method = "/projects/"+number(pid), "PATCH"
		}
		var project api.Project
		if err := a.call(method, path, map[string]string{"name": name}, &project); err != nil {
			return err
		}
		if a.json {
			return a.printJSON(project)
		}
		return a.message(fmt.Sprintf("Saved project #%d  %s", project.ID, clean(project.Name)))
	})
	cmd.Flags().StringVar(&name, "name", "", "project name")
	cmd.MarkFlagRequired("name")
	return cmd
}

func (a *app) assignment(remove bool) *cobra.Command {
	use, short, method := "assign PROJECT USER", "Assign a user to a project", "PUT"
	if remove {
		use, short, method = "unassign PROJECT USER", "Remove a user's assignment", "DELETE"
	}
	return command(use, short, 2, func(cmd *cobra.Command, args []string) error {
		project, err := id(args[0])
		if err != nil {
			return err
		}
		user, err := id(args[1])
		if err != nil {
			return err
		}
		path := fmt.Sprintf("/projects/%d/members/%d", project, user)
		if err := a.call(method, path, nil, nil); err != nil {
			return err
		}
		if remove {
			return a.message(fmt.Sprintf("Unassigned user #%d from project #%d.", user, project))
		}
		return a.message(fmt.Sprintf("Assigned user #%d to project #%d.", user, project))
	})
}
