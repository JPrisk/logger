package cli

import (
	"bytes"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestHelpWithoutLogin(t *testing.T) {
	t.Setenv("TIMELOG_CONFIG_DIR", t.TempDir())
	for _, args := range [][]string{{"help", "users", "edit"}, {"entries", "--help"}, {"help", "months", "close"}, {"--help"}} {
		var out bytes.Buffer
		if err := Run(t.Context(), args, strings.NewReader(""), &out, io.Discard); err != nil || !strings.Contains(out.String(), "Usage:") {
			t.Fatalf("failed help for %v: %s %v", args, out.String(), err)
		}
	}
}

func TestRejectsInvalidInputBeforeContactingServer(t *testing.T) {
	t.Setenv("TIMELOG_CONFIG_DIR", t.TempDir())
	for _, args := range [][]string{
		{"--profile=../a", "whoami"}, {"export", "--month", "2026-01", "--user", "0"},
		{"entries", "--month="}, {"entries", "--project=-4"}, {"entries", "--week", "2026-02-31"},
		{"export", "--from=2026-01-01"}, {"export", "--month=2026-01", "--week=2026-01-01"},
		{"export"}, {"entries", "show", "0"}, {"entries", "edit", "1"}, {"log", "-p", "2", "-d", "0"},
		{"login", "--tenant=test", "--email=user@example.org", "--server=http://evil.example.org"},
	} {
		err := Run(t.Context(), args, strings.NewReader(""), io.Discard, io.Discard)
		if err == nil || strings.Contains(err.Error(), "no login") {
			t.Errorf("expected input error for %v, got %v", args, err)
		}
	}
}

func TestOriginValidation(t *testing.T) {
	for _, s := range []string{"https://timelog.example", "http://127.0.0.1:8000", "http://localhost:8000/", "http://[::1]:8000"} {
		if _, err := serverURL(s); err != nil {
			t.Errorf("rejected %q: %v", s, err)
		}
	}
	for _, s := range []string{"http://remote.example", "http://localhost.evil.com", "https://foo.example/path", "http://user@localhost", "file:///tmp/api", "https://example.com?x", ""} {
		if _, err := serverURL(s); err == nil {
			t.Errorf("accepted %q", s)
		}
	}
}

func TestWholeMinutes(t *testing.T) {
	for input, want := range map[string]int{"1": 1, "45m": 45, "1h30m": 90, "1.5h": 90, "24h": 1440} {
		if n, err := parseDuration(input); n != want || err != nil {
			t.Errorf("%s got %d, %v", input, n, err)
		}
	}
	for _, s := range []string{"", "0", "-1", "1.5", "2.5m", "25h", "1441", "30s"} {
		if _, err := parseDuration(s); err == nil {
			t.Errorf("accepted %q", s)
		}
	}
}

type interrupted struct{}

func (interrupted) Read([]byte) (int, error) { return 0, io.ErrUnexpectedEOF }

func TestCSVNeverReplacesAnExistingFileByAccident(t *testing.T) {
	dir := t.TempDir()
	file := filepath.Join(dir, "results.csv")
	if err := saveCSV(file, strings.NewReader("first"), false); err != nil {
		t.Fatal(err)
	}
	if err := saveCSV(file, strings.NewReader("changed"), false); err == nil {
		t.Fatal("overwrote existing file")
	}
	broken := io.MultiReader(strings.NewReader("partial"), interrupted{})
	if err := saveCSV(file, broken, true); !errors.Is(err, io.ErrUnexpectedEOF) {
		t.Fatalf("copy: %v", err)
	}
	if data, err := os.ReadFile(file); err != nil || string(data) != "first" {
		t.Fatalf("unexpected contents %q, %v", data, err)
	}
	if err := saveCSV(file, strings.NewReader("new"), true); err != nil {
		t.Fatal(err)
	}
	if data, err := os.ReadFile(file); err != nil || string(data) != "new" {
		t.Fatalf("unexpected contents %q, %v", data, err)
	}
	if files, err := os.ReadDir(dir); err != nil || len(files) != 1 {
		t.Errorf("temporary files left: %v, %v", files, err)
	}
}
