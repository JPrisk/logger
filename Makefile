GO := go
ifneq ($(wildcard .tools/go/bin/go),)
GO := .tools/go/bin/go
export GOPATH := $(CURDIR)/.tools/gopath
export GOCACHE := $(CURDIR)/.tools/cache
endif

.PHONY: build setup serve demo test check e2e

build:
	$(GO) build -o bin/timelogd .
	$(GO) build -o bin/timelog ./cmd/timelog

setup: build
	@umask 077; mkdir -p storage; \
	if [ ! -e .env ]; then cp .env.example .env && bin/timelogd key:generate; fi
	@umask 077; bin/timelogd migrate

serve: setup
	@umask 077; exec bin/timelogd

DEMO_PORT ?= 8123
demo: build
	@env -i PATH="$(PATH)" sh scripts/demo.sh "$(DEMO_PORT)"

test:
	$(GO) test ./...

check: test
	$(GO) vet ./...
	$(GO) mod verify

e2e: build
	$(GO) test -tags=e2e -count=1 -v ./tests/e2e
