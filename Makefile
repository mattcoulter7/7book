.DEFAULT_GOAL := doctor
.PHONY: setup up down logs doctor

setup:
	docker compose run --rm --no-deps configure
	$(MAKE) up
	docker compose run --rm --no-deps ops npm run ops -- enroll-owner

up:
	docker compose up -d --build --wait --wait-timeout 600 gateway web authentik authentik-worker worker

down:
	docker compose down

logs:
	docker compose logs -f

doctor:
	docker compose run --rm --no-deps ops
