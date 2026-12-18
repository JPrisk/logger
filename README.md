# Timelog

Timelog tracks project time for separate organizations. The API is a TypeScript [Cloudflare Worker](https://developers.cloudflare.com/workers/) with Hono and [D1](https://developers.cloudflare.com/d1/). The TypeScript CLI runs on Node.js and talks to either the local Worker or its deployed HTTPS URL.

Use **Node.js 24.15+ on the 24.x line, or Node.js 26+**, with npm. The project pins Wrangler and the local Workers runtime in `package-lock.json`. Local development and tests use disposable or local storage and require no Cloudflare login.

## Try the demo

```sh
npm ci
npm run demo
```

The demo runs the Worker on `127.0.0.1:8123` with two tenants, sample projects, entries and four signed-in profiles. Copy the printed `export TIMELOG_CONFIG_DIR=...` line into a second terminal in this directory. Then try these commands.

```sh
./dist/timelog.js --profile staff projects
./dist/timelog.js --profile staff log -p 1 -d 45m --description "Design review"
./dist/timelog.js --profile reporting entries
./dist/timelog.js --profile reporting export --month "$(date +%Y-%m)" -o report.csv
./dist/timelog.js --profile admin projects members 1
./dist/timelog.js --profile other entries
```

The `other` profile belongs to the second tenant. Press Ctrl+C in the first terminal to stop the demo and remove the database and profiles. Run `unset TIMELOG_CONFIG_DIR` in the second terminal before using regular logins. Saved reports stay on disk. To choose another port, run `DEMO_PORT=8124 npm run demo`.

## Start a persistent local workspace

1. Install, build the CLI and migrate local D1. Local state lives in `.wrangler/state/`.

   ```sh
   npm ci
   npm run build:cli
   npm run db:migrate
   ```

2. Create an organization and its first admin. The operator command prompts for a hidden password of at least 12 characters and at most 72 bytes. To bring over an existing SQLite database, use [the import instructions](#import-an-existing-sqlite-workspace) in place of this step.

   ```sh
   npm run tenant:create -- --slug acme --name "Acme Studio" \
     --admin "Alex Morgan" --email alex@example.com
   ```

3. Start the local Worker. Use this command again on subsequent starts.

   ```sh
   npm run dev
   ```

4. In a second terminal, use the bundled CLI. The alias below is for the current shell. You can also run `npm run --silent timelog -- <command>` directly from the TypeScript sources.

   ```sh
   alias timelog="$PWD/dist/timelog.js"
   timelog login --tenant acme --email alex@example.com
   timelog whoami
   timelog --help
   ```

Repeat `tenant:create` with another slug for a separate organization. Email addresses are unique within a tenant. After login the API takes the tenant from the authenticated session. An admin has no access to other tenants.

## Deploy to Cloudflare

Only the API runs on Cloudflare. Keep the CLI on the machines that use it. **Use Workers Paid for this configuration.** Password verification uses scrypt with 32 MiB of working memory and can exceed the [Workers Free CPU allowance](https://developers.cloudflare.com/workers/platform/limits/#cpu-time). Keep the `nodejs_compat` flag enabled for [Node crypto](https://developers.cloudflare.com/workers/runtime-apis/nodejs/crypto/).

1. Install dependencies with `npm ci` and verify the project with `npm run check`. Authenticate Wrangler and create the D1 database once.

   ```sh
   npx wrangler login
   npm run db:create
   ```

2. Check that the selected Cloudflare account owns the intended `timelog` database. [wrangler.jsonc](wrangler.jsonc) binds it as `DB` by name. The pinned Wrangler can [resolve the binding on deploy](https://developers.cloudflare.com/workers/wrangler/configuration/#automatic-provisioning). You can also set `database_id` to the returned UUID explicitly. Leave `preview_database_id` set to `timelog-local` for local development.

3. Apply the [D1 migrations](https://developers.cloudflare.com/d1/reference/migrations/) to the remote database. Create the first tenant or import a previous workspace into the empty database.

   ```sh
   npm run db:migrate:remote
   npm run tenant:create -- --remote --slug acme --name "Acme Studio" \
     --admin "Alex Morgan" --email alex@example.com
   ```

4. Publish the Worker. Use the HTTPS origin printed by Wrangler in place of the example below.

   ```sh
   npm run deploy
   export TIMELOG_URL="https://timelog.<your-subdomain>.workers.dev"
   curl -fsS "$TIMELOG_URL/up"
   ./dist/timelog.js --profile production login --tenant acme --email alex@example.com
   ./dist/timelog.js --profile production whoami
   ```

Subsequent releases use `npm run check`, `npm run db:migrate:remote` and `npm run deploy`. The build uses `wrangler deploy --dry-run` and never publishes. The operator command hashes passwords locally and submits one atomic tenant-and-admin insert to D1 through Wrangler. There is no public provisioning endpoint. The Worker needs only its D1 binding. Keep Cloudflare credentials out of source control.

## Import an existing SQLite workspace

The Worker uses D1 in place of the former SQLite file or PostgreSQL server. To migrate the Go app's SQLite database, stop writes, back up the source, and apply the D1 migrations to an **empty** target. Skip `tenant:create` when importing. Rehearse locally before using `--remote`.

```sh
npm run db:migrate
npm run db:import:sqlite -- storage/timelog.sqlite
```

For a separate empty production database, use `npm run db:migrate:remote` and `npm run db:import:sqlite -- storage/timelog.sqlite --remote`. The importer opens the source read-only. It copies tenants, users, projects, assignments, entries, comments and closed months with their original IDs and display snapshots. It omits cached data and sessions. Sign in again with the original passwords. Successful logins upgrade imported bcrypt hashes to scrypt. Compare row counts and closed CSV reports with the original before switching users over. Direct PostgreSQL import is outside this tool's scope.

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

In an interactive terminal, run `timelog` for a menu. Commands like `timelog log` can ask for missing fields and show live project or entry choices. Complete commands run directly. The prompts use stderr. Disable prompts with `--no-input`, `TIMELOG_NO_INPUT=1`, or `--json`. In scripts, use `--password-stdin` for secrets and `--yes` for destructive operations.

- Use `--json` for structured results. Login prints identity details and keeps the token out of standard output. CSV export always produces CSV.
- `TIMELOG_PROFILE` sets the default named login. `TIMELOG_CONFIG_DIR` overrides the profile directory, which otherwise lives under the OS user configuration directory in `timelog`.
- Add `--server https://time.example.com` to the login command to select a remote API. You can also set `TIMELOG_URL` for login. Each saved token stays bound to its original server. Plain HTTP is limited to loopback addresses.
- Use `--password-stdin` with `npm run tenant:create --`, `login`, `users add` or `users edit` to read a password from a pipe. A saved profile holds a bearer token with a 30-day expiry. Treat the profile file as a secret. `timelog logout` revokes the current token and removes that profile.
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

## Verification and layout

```sh
npm run typecheck  # strict TypeScript checks
npm run build      # dist/timelog.js and a Wrangler dry run in dist/worker
npm test           # unit tests and HTTP tests against local Workers and D1
npm run e2e        # compiled CLI against a temporary loopback Worker
npm run check      # all checks and builds
```

Make shortcuts remain available for `setup`, `serve`, `build`, `demo`, `test`, `e2e` and `check`. Use `make demo DEMO_PORT=8124` to choose a demo port.

- `src/worker/` contains the Hono routes, session checks, tenant-scoped queries, and streaming JSON and CSV responses.
- `src/cli/` contains the Commander client, interactive prompts, profile storage and presentation.
- `src/shared/` holds the API types, calendar rules, password hashing and input validation.
- `migrations/` contains the D1 schema, including tenant-aware foreign keys, access revocation and closure triggers. A closure computes totals and snapshots historical labels in one statement. Competing writes are either counted or rejected.
- `scripts/` contains the CLI build, demo, tenant setup and optional SQLite import. The local tests and demo use the Wrangler bundle with Miniflare and isolated D1 state.

The Worker reads entry and comment rows in pages of 256 to limit memory use. Very large reports are subject to [D1 request and query limits](https://developers.cloudflare.com/d1/platform/limits/). Use narrower inclusive date ranges for large exports.
