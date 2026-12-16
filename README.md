# Timelog

A multi-tenant time tracker with a [Laravel Go](https://laravel.com/go/docs) HTTP API and a standalone Go CLI. The API uses `go.laravel.com` v0.3.0. The default database is SQLite. PostgreSQL is supported for shared deployments.

## Try the demo

With Go 1.27+ and Make, run the following from the project root.

```sh
make demo
```

The demo uses a temporary SQLite database on `127.0.0.1:8123`. It creates two tenants, sample projects, entries and four signed-in profiles. Copy the printed `export TIMELOG_CONFIG_DIR=...` line into a **second terminal** in this directory. Then try these commands.

```sh
./bin/timelog --profile staff projects
./bin/timelog --profile staff log -p 1 -d 45m --description "Design review"
./bin/timelog --profile reporting entries
./bin/timelog --profile reporting export --month "$(date +%Y-%m)" -o report.csv
./bin/timelog --profile admin projects members 1
./bin/timelog --profile other entries
```

The `other` profile belongs to the second tenant. Press Ctrl+C in the first terminal to stop the demo and remove its database and login profiles. Run `unset TIMELOG_CONFIG_DIR` in the second terminal before using your regular logins. A CSV you saved stays on disk. The demo requires a POSIX shell, curl and OpenSSL. Use `make demo DEMO_PORT=8124` if the default port is busy.

## Start a persistent workspace

The Makefile uses `.tools/go/bin/go` when present and otherwise uses `go` on your PATH. Both binaries build from this Go module. No PHP, Composer, Node.js or separate database service is needed for the SQLite setup.

1. Build, generate a local `.env` on first use, and run the migrations.

   ```sh
   make setup
   ```

2. Create an organization and its first admin. Choose a unique tenant slug and supply your own details. The password prompt is hidden. Passwords must contain at least 12 characters and at most 72 bytes.

   ```sh
   ./bin/timelogd tenant:create --slug acme --name "Acme Studio" \
       --admin "Alex Morgan" --email alex@example.com
   ```

3. Start the API in this terminal. On subsequent starts, `make serve` also rebuilds the app and applies pending migrations.

   ```sh
   ./bin/timelogd
   ```

4. In a second terminal at the project root, sign in with that password.

   ```sh
   export PATH="$PWD/bin:$PATH"
   timelog login --tenant acme --email alex@example.com
   timelog whoami
   timelog --help
   ```

Repeat `tenant:create` on the server with another slug for a separate organization. The same email can belong to different tenants. Users sign in with a slug, email and password. The API derives the tenant for every subsequent request from the authenticated session. An admin has no access to other tenants.

## Permissions

| Action within one tenant | Admin | Reporting | Staff |
| --- | --- | --- | --- |
| View users, assignments and monthly totals | Yes | Yes | No |
| Create and edit accounts, projects and assignments | Yes | No | No |
| View projects | All | All | Assigned |
| Read entries and comments | All | All | Own entries on assigned projects |
| Create or edit time entries | All open entries | No | Own entries on assigned projects |
| Add and edit comments | All open entries | No | Own comments on own entries |
| Delete entries or comments | Open months only | No | No |
| Export CSV | Yes | Yes | No |
| Permanently close a calendar month | Yes | No | No |

**Month closure is final.** Closing a month locks all its dates, including days with no entries. Nobody can create, edit, delete or move time into or out of that month, or change its comments. Closing also captures the project names, user names, email addresses and comment author names for historical reports. Later profile changes leave those exports unchanged.

## Common workflows

Examples assume the first tenant in a fresh database. Substitute the IDs printed by your commands. The `--profile` flag keeps multiple logins separate. Omit it to use the default profile.

### Admin

```sh
timelog users add --name "Sam Taylor" --email sam@example.com --role staff
timelog users add --name "Robin Patel" --email robin@example.com --role reporting
timelog users
timelog projects add --name "Website launch"
timelog projects assign 1 2
timelog projects members 1
timelog projects edit 1 --name "Website relaunch"
timelog log -p 1 --user 2 --date 2026-12-16 -d 30m --description "Planning"
```

An admin can log on behalf of an active staff member or admin. Reporting users cannot receive assignments. Removing an assignment hides that project's entries from the staff member while preserving them for admins and reporting.

### Staff

```sh
timelog --profile sam login --tenant acme --email sam@example.com
timelog --profile sam projects
timelog --profile sam log -p 1 -d 1h30m --date 2026-12-16 --description "QA" --comment "Ready for review"
timelog --profile sam entries
timelog --profile sam entries edit 2 --duration 105 --description "QA and fixes"
timelog --profile sam entries comment 2 --text "Reviewed"
timelog --profile sam entries show 2
timelog --profile sam comments edit 1 --text "Ready for final review"
```

`log` defaults to today's date on the CLI machine. Supply `--date YYYY-MM-DD` to enter another date. A work date stays the same across time zones. Durations are whole minutes from 1 through 1,440 per entry. `90`, `90m` and `1h30m` are equivalent. Use `entries edit ID --description ""` to clear a description.

### Reporting

```sh
timelog --profile reports login --tenant acme --email robin@example.com
timelog --profile reports entries --week 2026-12-16
timelog --profile reports export --week 2026-12-16 -o week.csv
timelog --profile reports export --month 2026-12 -o month.csv
timelog --profile reports export --from 2026-11-17 --to 2026-12-16 -o period.csv
```

- `--week` chooses the Monday through Sunday containing the supplied date. `--month` uses a calendar month. `--from` and `--to` include both dates.
- Exports require exactly one period. `entries` lists all visible dates when you omit a period. Both commands accept `--project ID` and `--user ID` to narrow results.
- CSV goes to standard output by default. `--out FILE` writes to a temporary file first and refuses to overwrite a file unless you pass `--force`.
- Each row contains one entry, exact integer minutes, hours rounded to two decimals, its description, a JSON array of comments with authors and timestamps, and the lock status. Sum `minutes` for exact totals. Text that could be interpreted as a spreadsheet formula gets a leading apostrophe.

### Close a month or change account access

As an admin, review the month's entries before confirming the permanent lock.

```sh
timelog entries --month 2026-12
timelog months close 2026-12
timelog months
```

The CLI asks for confirmation before closing a month or deleting a record. `--yes` skips that prompt.

To remove a project assignment, disable an account, or restore access with a new password, use the corresponding commands below.

```sh
timelog projects unassign 1 2
timelog users edit 2 --active=false
timelog users edit 2 --active=true --reset-password
timelog projects assign 1 2
```

The API rejects attempts to demote or disable the last active admin. Disabling an account or switching it to reporting removes assignments. Changing a role, email or password, or disabling an account, revokes that user's sessions.

## Profiles and scripts

- Use `--json` for structured results. Login prints identity details and keeps the token out of standard output. CSV export always produces CSV.
- `TIMELOG_PROFILE` sets the default named login. `TIMELOG_CONFIG_DIR` overrides the profile directory, which otherwise lives under the OS user configuration directory in `timelog`.
- Add `--server https://time.example.com` to the login command to select a remote API. You can also set `TIMELOG_URL` for login. Each saved token stays bound to its original server. Plain HTTP is limited to loopback addresses.
- Use `--password-stdin` with `tenant:create`, `login`, `users add` or `users edit` to read a password from a pipe. A saved profile holds a bearer token with a 30-day expiry. Treat the profile file as a secret. `timelog logout` revokes the current token and removes that profile.
- `timelog entries --help` and `timelog help users edit` work before login.

## HTTP API

The default origin is `http://127.0.0.1:8000`. Health is available at `GET /up`. Send JSON to `POST /api/sessions` with `tenant`, `email` and `password`, then use `Authorization: Bearer <token>` for protected endpoints.

| Method | Path | Purpose |
| --- | --- | --- |
| GET, DELETE | `/api/me` (GET), `/api/sessions/current` (DELETE) | Identity and logout |
| GET, POST | `/api/users` | List and create users |
| PATCH | `/api/users/{id}` | Update name, email, role, active status or password |
| GET, POST | `/api/projects` | List and create projects |
| PATCH | `/api/projects/{id}` | Rename a project |
| GET | `/api/projects/{id}/members` | List assignments |
| PUT, DELETE | `/api/projects/{id}/members/{user}` | Assign or unassign |
| GET, POST | `/api/entries` | Filter or log time |
| GET, PATCH, DELETE | `/api/entries/{id}` | Read, edit or remove an entry |
| POST | `/api/entries/{id}/comments` | Add a comment with `text` |
| PATCH, DELETE | `/api/comments/{id}` | Edit or remove a comment |
| GET | `/api/closed-months` | List closures and totals |
| PUT | `/api/closed-months/{YYYY-MM}` | Close a month |
| GET | `/api/export.csv` | Stream the CSV report |

For example, `POST /api/entries` accepts this body.

```json
{
  "project_id": 1,
  "date": "2026-12-16",
  "minutes": 90,
  "description": "Design review",
  "comment": "Approved"
}
```

The list and export routes accept `week`, `month`, `from`, `to`, `project_id` and `user_id` query parameters. A missing or expired token returns 401. Role restrictions return 403. Out-of-scope records return 404. Locked months and duplicate resources return 409. Invalid fields return 422.

## Configuration and verification

Set `DATABASE_URL` in `.env` before migrating. The default is `sqlite:storage/timelog.sqlite`. For PostgreSQL, use a connection URL such as `postgres://user:password@localhost:5432/timelog`. Keep the key and database credentials private. For a deployed service, use a unique `APP_KEY`, `APP_ENV=production`, `APP_DEBUG=false`, your HTTPS `APP_URL` and an HTTPS reverse proxy. Apply migrations with `bin/timelogd migrate --force` during deployment. Laravel Go is in beta, and the dependency is pinned in `go.mod`.

```sh
make check       # unit and API tests, go vet, module checksum verification
make e2e         # starts temporary servers and exercises the compiled CLI
```

Unit and API tests default to isolated in-memory SQLite databases. Set `TIMELOG_TEST_DATABASE_URL` to a dedicated PostgreSQL test connection to run the API suite there. Laravel's test runner creates separate test databases and requires permission to do so. The end-to-end tests always use temporary SQLite files and loopback ports.
