//go:build e2e

package e2e

import (
	"bytes"
	"encoding/csv"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"timelog/internal/api"
)

const password = "e2e isolated test-only password"

type live struct {
	t                *testing.T
	dir, bin, origin string
	env              []string
}

func (l *live) command(name string, args ...string) *exec.Cmd {
	cmd := exec.Command(filepath.Join(l.bin, name), args...)
	cmd.Dir = l.dir
	cmd.Env = l.env
	return cmd
}

func (l *live) daemon(args ...string) {
	l.t.Helper()
	cmd := l.command("timelogd", args...)
	cmd.Stdin = strings.NewReader(password + "\n")
	if output, err := cmd.CombinedOutput(); err != nil {
		l.t.Fatalf("%s failed: %v\n%s", args[0], err, output)
	}
}

func start(t *testing.T) *live {
	t.Helper()
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	server := listener.Addr().(*net.TCPAddr)
	listener.Close()
	bin, err := filepath.Abs("../../bin")
	if err != nil {
		t.Fatal(err)
	}
	l := &live{t: t, dir: t.TempDir(), bin: bin, origin: "http://" + server.String()}
	l.env = []string{
		"APP_ENV=local", "APP_DEBUG=false", "APP_URL=" + l.origin, "SERVER_HOST=127.0.0.1", "SERVER_PORT=" + strconv.Itoa(server.Port),
		"DATABASE_URL=sqlite:timelog.sqlite", "BCRYPT_ROUNDS=4", "CACHE_STORE=database", "OTEL_SDK_DISABLED=true",
		"TIMELOG_CONFIG_DIR=" + filepath.Join(l.dir, "profiles"), "TIMELOG_URL=" + l.origin,
	}
	l.daemon("migrate")
	l.daemon("tenant:create", "--slug=acme", "--name=Acme", "--admin=Alex", "--email=admin@example.com", "--password-stdin")
	cmd := l.command("timelogd")
	cmd.Stdout, cmd.Stderr = t.Output(), t.Output()
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_ = cmd.Process.Signal(os.Interrupt)
		if err := cmd.Wait(); err != nil {
			t.Errorf("stopping server: %v", err)
		}
	})
	client := http.Client{Timeout: time.Second}
	for range 100 {
		res, err := client.Get(l.origin + "/up")
		if err == nil {
			res.Body.Close()
			if res.StatusCode == http.StatusOK {
				return l
			}
		}
		time.Sleep(25 * time.Millisecond)
	}
	t.Fatal("API did not start")
	return nil
}

func (l *live) run(profile string, args ...string) (string, string, error) {
	cmd := l.command("timelog", append([]string{"--profile", profile}, args...)...)
	cmd.Stdin = strings.NewReader(password + "\n")
	var out, errOut bytes.Buffer
	cmd.Stdout, cmd.Stderr = &out, &errOut
	err := cmd.Run()
	return out.String(), errOut.String(), err
}

func (l *live) ok(profile string, args ...string) string {
	l.t.Helper()
	out, stderr, err := l.run(profile, args...)
	if err != nil {
		l.t.Fatalf("timelog %v failed: %v\n%s", args, err, stderr)
	}
	return out
}

func (l *live) fails(profile, reason string, args ...string) {
	l.t.Helper()
	out, stderr, err := l.run(profile, args...)
	if err == nil || !strings.Contains(stderr, reason) || out != "" {
		l.t.Fatalf("expected failure containing %q from %v, got %v %q %q", reason, args, err, out, stderr)
	}
}

func result[T any](l *live, profile string, args ...string) T {
	l.t.Helper()
	out := l.ok(profile, append(args, "--json")...)
	var value T
	if err := json.Unmarshal([]byte(out), &value); err != nil {
		l.t.Fatalf("bad JSON: %v %s", err, out)
	}
	return value
}

func (l *live) login(role string) {
	l.t.Helper()
	me := result[api.Identity](l, role, "login", "--tenant=acme", "--email="+role+"@example.com", "--password-stdin")
	if me.Tenant != "acme" || me.User.Role != role {
		l.t.Fatalf("unexpected login: %+v", me)
	}
}

func TestLiveCLI(t *testing.T) {
	l := start(t)
	l.login("admin")
	var staff api.User
	for _, role := range []string{"staff", "reporting"} {
		u := result[api.User](l, "admin", "users", "add", "--role", role, "--name", role, "--email", role+"@example.com", "--password-stdin")
		if role == "staff" {
			staff = u
		}
		l.login(role)
	}
	p := result[api.Project](l, "admin", "projects", "add", "--name", "Field work")
	pid, uid := fmt.Sprint(p.ID), fmt.Sprint(staff.ID)
	l.ok("admin", "projects", "assign", pid, uid)
	t.Log(l.ok("staff", "projects"))
	entry := result[api.Entry](l, "staff", "log", "-p", pid, "-d", "1h30m", "--date", "2026-12-16", "--description", "Workshop, onsite")
	eid := fmt.Sprint(entry.ID)
	if entry.UserID != staff.ID || entry.Minutes != 90 {
		t.Fatalf("bad log: %+v", entry)
	}
	l.ok("staff", "entries", "edit", eid, "--duration=2h")
	l.ok("staff", "entries", "comment", eid, "--text", "Updated time")
	t.Log(l.ok("reporting", "entries", "show", eid))
	t.Log(l.ok("reporting", "entries", "--week", "2026-12-14"))
	l.fails("reporting", "HTTP 403", "entries", "edit", eid, "--duration=1h")
	l.fails("staff", "HTTP 403", "export", "--month=2026-12")
	l.ok("reporting", "export", "--from=2026-12-16", "--to=2026-12-16", "--out=times.csv")
	data, err := os.ReadFile(filepath.Join(l.dir, "times.csv"))
	if err != nil {
		t.Fatal(err)
	}
	rows, err := csv.NewReader(bytes.NewReader(data)).ReadAll()
	if err != nil || len(rows) != 2 || rows[1][7] != "120" || rows[1][9] != "Workshop, onsite" || !strings.Contains(rows[1][10], "Updated time") {
		t.Fatalf("bad export: %q %v", data, err)
	}
	l.fails("reporting", "already exists", "export", "--month=2026-12", "--out=times.csv")
	l.fails("admin", "cancelled", "months", "close", "2026-12")
	t.Log(l.ok("admin", "months", "close", "2026-12", "--yes"))
	l.fails("admin", "HTTP 409", "entries", "edit", eid, "--duration=140")
	l.fails("staff", "HTTP 409", "log", "-p", pid, "-d", "30m", "--date=2026-12-03")
	l.ok("staff", "logout")
	l.fails("staff", "no login", "whoami")
	l.ok("reporting", "whoami")
}

func TestCloseCompetingWithWrites(t *testing.T) {
	l := start(t)
	l.login("admin")
	p := result[api.Project](l, "admin", "projects", "add", "--name", "Concurrency")
	pid := fmt.Sprint(p.ID)
	l.ok("admin", "log", "-p", pid, "-d", "5", "--date", "2026-12-01")

	type outcome struct {
		closing        bool
		output, stderr string
		err            error
	}
	const writers = 10
	results := make(chan outcome, writers+2)
	gate := make(chan struct{})
	for i := range writers + 2 {
		go func() {
			args := []string{"log", "-p", pid, "-d", "10", "--date", "2026-12-15", "--json"}
			closing := i == 3 || i == 8
			if closing {
				args = []string{"months", "close", "2026-12", "--yes", "--json"}
			}
			<-gate
			out, stderr, err := l.run("admin", args...)
			results <- outcome{closing, out, stderr, err}
		}()
	}
	close(gate)
	var closed api.Month
	var successes, closers int
	for range writers + 2 {
		res := <-results
		if res.err != nil {
			if !strings.Contains(res.stderr, "HTTP 409") {
				t.Errorf("unexpected write error: %s", res.stderr)
			}
			continue
		}
		if res.closing {
			closers++
			if err := json.Unmarshal([]byte(res.output), &closed); err != nil {
				t.Error(err)
			}
		} else {
			successes++
		}
	}
	rows := result[[]api.Entry](l, "admin", "entries", "--month=2026-12")
	if closers != 1 || closed.Entries != int64(successes+1) || len(rows) != successes+1 || closed.Minutes != int64(successes*10+5) {
		t.Fatalf("%d closes, %d successful writes and %d entries, closure %+v", closers, successes, len(rows), closed)
	}
	for _, entry := range rows {
		if !entry.Closed {
			t.Errorf("entry %d escaped the lock", entry.ID)
		}
	}
}
