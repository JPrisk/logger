#!/bin/sh
# Run from make demo with a clean environment and an isolated working directory.
set -eu
umask 077
bin="$(cd "$(dirname "$0")/../bin" && pwd)"
demo="$(mktemp -d /tmp/timelog-demo.XXXXXXXX)"
server_pid=
cleanup() {
    if [ -n "$server_pid" ]; then
        kill "$server_pid" 2>/dev/null || true
        wait "$server_pid" 2>/dev/null || true
    fi
    cd /
    rm -rf "$demo"
}
trap cleanup EXIT
trap 'exit 0' INT TERM HUP
cd "$demo"

export APP_ENV=local SERVER_HOST=127.0.0.1 SERVER_PORT="${1:-8123}"
export APP_URL="http://$SERVER_HOST:$SERVER_PORT" DATABASE_URL=sqlite:demo.sqlite
export CACHE_STORE=database OTEL_SDK_DISABLED=true
export TIMELOG_CONFIG_DIR="$demo/profiles" TIMELOG_URL="$APP_URL"
password="$(openssl rand -hex 24)"
"$bin/timelogd" migrate --quiet
for tenant in studio orchard; do
    printf '%s\n' "$password" | "$bin/timelogd" tenant:create --slug "$tenant" --name "$tenant" \
        --admin "Alex Morgan" --email admin@example.com --password-stdin --quiet
done
"$bin/timelogd" >server.log 2>&1 &
server_pid=$!
tries=0
until grep -q 'Server running' server.log && curl -fsS "$APP_URL/up" >/dev/null 2>&1; do
    if ! kill -0 "$server_pid" 2>/dev/null || [ "$tries" -ge 100 ]; then
        cat server.log >&2
        echo "Could not start the demo. Try make demo DEMO_PORT=8124." >&2
        exit 1
    fi
    tries=$((tries+1))
    sleep 0.1
done

run() {
    profile=$1
    shift
    "$bin/timelog" --profile "$profile" "$@"
}
login() {
    printf '%s\n' "$password" | run "$1" login --tenant "$2" --email "$3@example.com" --password-stdin
}
seed() {
    login admin studio admin
    login other orchard admin
    printf '%s\n' "$password" | run admin users add --name "Sam Taylor" --email staff@example.com --role staff --password-stdin
    printf '%s\n' "$password" | run admin users add --name "Robin Patel" --email reporting@example.com --role reporting --password-stdin
    login staff studio staff
    login reporting studio reporting
    run admin projects add --name "Brand refresh"
    run admin projects add --name "Website launch"
    run other projects add --name "Harvest planning"
    # The two admins are the first users in this fresh database.
    run admin projects assign 1 3
    run staff log -p 1 -d 1h30m --description "Design review" --comment "Shared updated mockups"
    run admin log -p 2 -d 45m --description "Plan deployment"
    run other log -p 3 -d 2h --description "Review schedule"
}
seed >/dev/null
unset password

printf '\nTimelog demo  ·  %s\n\n' "$APP_URL"
run reporting entries
cat <<EOF

In a second terminal in the project directory, run

  export TIMELOG_CONFIG_DIR='$TIMELOG_CONFIG_DIR'
  ./bin/timelog --profile staff projects
  ./bin/timelog --profile staff log -p 1 -d 45m --description "New designs"
  ./bin/timelog --profile reporting export --month $(date +%Y-%m)
  ./bin/timelog --profile admin users
  ./bin/timelog --profile other entries

The other profile belongs to a separate tenant.
Press Ctrl+C here to remove the demo database and profiles.
EOF
wait "$server_pid"
