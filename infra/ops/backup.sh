#!/bin/sh
set -eu
umask 077

case "${SEVEN_BACKUP_NAME:-}" in
  ""|*[!a-zA-Z0-9_-]*) echo "Provide a name using letters, numbers, underscores or hyphens." >&2; exit 1 ;;
esac
destination="/backup/$SEVEN_BACKUP_NAME"

app() { command=$1; shift; PGPASSWORD="$APP_DB_PASSWORD" "$command" -h db -U seven -d seven "$@"; }
identity() { command=$1; shift; PGPASSWORD="$AUTH_DB_PASSWORD" "$command" -h auth-db -U authentik -d authentik "$@"; }

verify_restore() {
  sha256sum -c SHA256SUMS
  cmp -s /configuration/.env settings.env || { echo "Configuration does not match this backup." >&2; exit 1; }
  tables="SELECT count(*) FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE'"
  if [ "$(app psql -Atc "$tables")" -ne 0 ] || [ "$(identity psql -Atc "$tables")" -ne 0 ] ||
     [ -n "$(ls -A /book-data)" ] || [ -n "$(ls -A /auth-data)" ]; then
    echo "Restore requires fresh databases and empty data volumes." >&2
    exit 1
  fi
}

case "${1:-}" in
  backup)
    mkdir "$destination"
    app pg_dump -Fc -f "$destination/book.dump"
    identity pg_dump -Fc -f "$destination/identity.dump"
    tar -C /book-data -cf "$destination/book-data.tar" .
    tar -C /auth-data -cf "$destination/identity-data.tar" .
    tar -C /blueprints -cf "$destination/blueprints.tar" .
    cp /configuration/.env "$destination/settings.env"
    cd "$destination"
    sha256sum book.dump identity.dump book-data.tar identity-data.tar blueprints.tar settings.env > SHA256SUMS
    if [ "${BLOB_BACKEND:-local}" = 's3' ]; then
      touch objects.required
      sha256sum objects.required >> SHA256SUMS
      echo "Database and local volumes saved. The S3 checkpoint is pending."
    else
      echo "Backup saved to .local/backups/$SEVEN_BACKUP_NAME"
    fi
    ;;
  verify-restore)
    cd "$destination"
    verify_restore
    ;;
  restore)
    cd "$destination"
    verify_restore
    if [ -f objects.required ] && [ ! -f objects/manifest.json ]; then
      echo "This backup has no completed S3 checkpoint." >&2
      exit 1
    fi
    app pg_restore --single-transaction --no-owner book.dump
    identity pg_restore --single-transaction --no-owner identity.dump
    tar -C /book-data -xf book-data.tar
    tar -C /auth-data -xf identity-data.tar
    echo "Backup restored. Run 7book startup to apply any newer migrations."
    ;;
  *) echo "Select backup, verify-restore or restore." >&2; exit 1 ;;
esac
