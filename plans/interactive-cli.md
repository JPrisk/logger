# Interactive CLI: scope

Status: approved, in progress
Date: 2026-12-16 (decisions 2026-12-17)

## Recommendation

Add a **"fill in the blanks" mode**. When `timelog` runs in a terminal and a required flag or argument is missing, it asks for it instead of failing. Running plain `timelog` with no arguments opens a menu.

Estimate: **3–4 days**. No API changes. Scripts keep working exactly as they do now.

## Options considered

| Option | What the user gets | Effort | Verdict |
|---|---|---|---|
| **A. Prompt for what's missing, plus a root menu** | `timelog log` asks for project (pick from a list), duration, date and description. Typing the full command still works. | 3–4 days | **Recommended** |
| B. Full-screen TUI (bubbletea) | An app-like screen with entry tables, editing in place, and navigation | 2–3 weeks | Effectively a second client to maintain |
| C. REPL shell (`timelog shell`) | A `timelog>` prompt where you type subcommands without the `timelog` prefix | 1–2 days | Commands are still typed in full, so it barely helps |

## Why option A fits this codebase

- **Cobra's run order helps.** In cobra v1.10.2 (`command.go:968-1010`) the order is: validate positional args, then `PreRunE`, then check required flags, then `RunE`. A `PreRunE` hook can therefore prompt and call `cmd.Flags().Set(...)` before cobra enforces `MarkFlagRequired`.
- **`Set` also marks the flag as `Changed`.** Every `Changed("x")` check in the edit commands keeps working without changes.
- **Terminal detection already exists.** `internal/cli/account.go:66` uses `term.IsTerminal` for the password prompt. Reuse it.
- **The tests stay non-interactive.** `internal/cli/cli_test.go` passes a `strings.NewReader` as stdin, which is not a terminal, so no prompts appear and the current tests pass unchanged.

## Work breakdown

### Phase 1: Plumbing (about half a day)

1. Add `github.com/charmbracelet/huh`, a forms library with text inputs, lists to pick from, and confirm prompts.
2. Add `a.interactive()`: true only when stdin and stderr are terminals, `--json` is off, and the new `--no-input` flag / `TIMELOG_NO_INPUT` are not set.
3. Replace `cobra.ExactArgs(n)` in the `command()` helper (`internal/cli/root.go:79`) with a check that accepts 0 args when interactive. Otherwise cobra rejects `timelog entries show` before any prompt can run.
4. Map Ctrl-C (`huh.ErrUserAborted`) to the existing `"cancelled"` error.
5. Draw prompts on stderr, so `export -o -` still writes clean CSV to stdout.

### Phase 2: Prompts per command (about 1–1.5 days)

| Command | What it would prompt for |
|---|---|
| `log` / `entries add` | project, duration (checked with `parseDuration`), date (defaults to today), description, optional comment |
| `entries edit` | entry, then which fields to change, then each value pre-filled with the current one (needs a `GET` first) |
| `users add` / `edit` | name, email, role (picked from a list), password (existing hidden prompt) |
| `projects add` / `edit` / `assign` / `unassign` | name, project, user |
| `export` / `months close` / `login` | period type and value, output file; month; tenant and email |

### Phase 3: Pick lists from live data (about 1 day)

- Lists come from existing endpoints: `/projects`, `/users`, `/entries?week=…`, `/closed-months`.
- **Role gap:** staff get 403 on `/users` and on project members. The picker must fall back to typing an ID. The `--user` prompt should only appear for admins.
- Run names through the existing `clean()` before showing them in a list.

### Phase 4: Root menu (about half a day)

- Give the root command a `RunE`: when interactive, show a list of the commands in their existing help groups (Time tracking, Team and reports, Account), then run the chosen one. Without a terminal, keep printing help.

### Phase 5: Tests (about half to 1 day)

- huh has an accessible mode that reads plain lines from a reader. Use it to drive prompts from test strings.
- Add one test proving that a non-terminal run with a missing flag still errors the way it does now.

## Decisions (2026-12-17)

1. **Library:** huh (`github.com/charmbracelet/huh`).
2. **Root menu:** in scope (Phase 4).
