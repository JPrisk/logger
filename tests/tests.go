package tests

import (
	"os"
	"testing"

	"go.laravel.com/laraveltest"

	"timelog/bootstrap"
)

func New(t testing.TB) *laraveltest.Client {
	url := os.Getenv("TIMELOG_TEST_DATABASE_URL")
	if url == "" {
		url = "sqlite::memory:"
	}
	return laraveltest.New(t, bootstrap.Options(), laraveltest.Env(map[string]string{
		"APP_ENV": "testing", "APP_DEBUG": "true",
		"APP_KEY":      "base64:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
		"DATABASE_URL": url, "CACHE_STORE": "memory", "SESSION_DRIVER": "memory",
		"BCRYPT_ROUNDS": "4", "QUEUE_CONNECTION": "sync", "OTEL_SDK_DISABLED": "true",
	}), laraveltest.RefreshDatabase)
}
