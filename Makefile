DEMO_PORT ?= 8123
.DEFAULT_GOAL := build

.PHONY: build setup serve demo test check e2e

# Install the locked toolchain on a fresh checkout.
node_modules/.package-lock.json: package.json package-lock.json
	npm ci

build: node_modules/.package-lock.json
	npm run build

setup: build
	npm run db:migrate

serve: setup
	npm run dev

demo: node_modules/.package-lock.json
	DEMO_PORT=$(DEMO_PORT) npm run demo

test: node_modules/.package-lock.json
	npm test

check: node_modules/.package-lock.json
	npm run check

e2e: node_modules/.package-lock.json
	npm run e2e
