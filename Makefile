.DEFAULT_GOAL := doctor
.PHONY: setup up down logs doctor backup restore

setup:
	docker compose run --rm --no-deps configure
	$(MAKE) up
	docker compose run --rm --no-deps ops npm run ops -- enroll-owner

up:
	docker compose stop worker
	docker compose up -d --build --wait --wait-timeout 600 gateway web authentik authentik-worker worker renderer

down:
	docker compose down

logs:
	docker compose logs -f

doctor:
	docker compose run --rm --no-deps ops

backup:
	@set -eu; writers="$$(docker compose ps --services --status running web worker renderer authentik authentik-worker)"; \
	export SEVEN_BACKUP_NAME="$${BACKUP_NAME:-$$(date +%Y%m%d-%H%M%S)}"; \
	docker compose up -d --wait db auth-db; \
	if [ -n "$$writers" ]; then trap 'docker compose start $$writers' EXIT; docker compose stop $$writers; fi; \
	docker compose run --rm --no-deps backup-files backup; \
	if [ -f ".local/backups/$$SEVEN_BACKUP_NAME/objects.required" ]; then docker compose run --rm --no-deps --user 0:0 ops npm run ops -- backup-objects; fi

restore:
	@set -eu; case "$${BACKUP_NAME:-}" in ''|*[!a-zA-Z0-9_-]*) echo "Provide BACKUP_NAME"; exit 1;; esac; \
	config=".local/backups/$$BACKUP_NAME/settings.env"; test -f "$$config"; \
	if [ ! -e .env ]; then cp "$$config" .env; fi; \
	cmp -s "$$config" .env || { echo "Restore needs the configuration from the backup"; exit 1; }; \
	test -z "$$(docker compose ps --services --status running web worker renderer authentik authentik-worker)" || \
	{ echo "Stop application and authentik services before restore"; exit 1; }; \
	docker compose up -d --wait db auth-db; \
	export SEVEN_BACKUP_NAME="$$BACKUP_NAME"; \
	if [ -f ".local/backups/$$BACKUP_NAME/objects.required" ]; then \
	  docker compose run --rm --no-deps backup-files verify-restore; \
	  if docker compose config --services | grep -qx object-init; then docker compose up -d objects; docker compose run --rm --no-deps object-init; fi; \
	  docker compose run --rm --no-deps --user 0:0 ops npm run ops -- restore-objects; \
	fi; \
	docker compose run --rm --no-deps backup-files restore
	$(MAKE) up
