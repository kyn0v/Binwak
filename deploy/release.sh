#!/usr/bin/env bash
# Run on the server after staging dist/ and both package files in .incoming/.
# Only build output and dependency manifests are restored. Database migrations
# and other application side effects are not undone by a code rollback.
# Exit 0 = healthy release, 1 = rejected bundle or healthy rollback,
# 2 = deployment failed and rollback failed or was unavailable.
set -euo pipefail

APP_PATH="${APP_PATH:?APP_PATH is required}"
HEALTH_URL="${HEALTH_URL:-http://127.0.0.1:3000/api/health}"
PM2_NAME="${PM2_NAME:-binwak-api}"
KEEP="${KEEP:-3}"
DB_BACKUP_KEEP="${DB_BACKUP_KEEP:-7}"
DB_PATH="${DB_PATH:-$APP_PATH/data/bingo.db}"

log() { printf '[release] %s\n' "$*"; }

if [[ ! "$KEEP" =~ ^[1-9][0-9]*$ ]]; then
  log "ERROR: KEEP must be a positive integer"
  exit 1
fi

if [[ ! "$DB_BACKUP_KEEP" =~ ^[1-9][0-9]*$ ]]; then
  log "ERROR: DB_BACKUP_KEEP must be a positive integer"
  exit 1
fi

if [[ -x "$APP_PATH/.runtime/node/bin/node" ]]; then
  export PATH="$APP_PATH/.runtime/node/bin:$PATH"
fi

if [[ "$(node -p 'process.versions.node.split(".")[0]')" != 26 ]]; then
  log "ERROR: Node.js 26 is required, matching .nvmrc and CI; live files unchanged"
  exit 1
fi

RELEASES="$(dirname "$APP_PATH")/releases"
DB_BACKUPS="$(dirname "$APP_PATH")/db-backups"
INCOMING="$APP_PATH/.incoming"
for item in dist package.json package-lock.json; do
  if [[ ! -e "$INCOMING/$item" ]]; then
    log "ERROR: incomplete incoming bundle, missing $item"
    exit 1
  fi
done
if [[ ! -d "$INCOMING/dist" || ! -f "$INCOMING/package.json" || ! -f "$INCOMING/package-lock.json" ]]; then
  log "ERROR: incoming bundle has invalid file types"
  exit 1
fi

backup_database() {
  if [[ ! -f "$DB_PATH" ]]; then
    log "No existing database at $DB_PATH; skipping pre-release DB backup"
    return 0
  fi
  if [[ ! -d "$APP_PATH/node_modules/better-sqlite3" ]]; then
    log "better-sqlite3 not present in $APP_PATH/node_modules; skipping pre-release DB backup"
    return 0
  fi
  mkdir -p "$DB_BACKUPS"
  local dest="$DB_BACKUPS/bingo-$(date +%Y%m%d-%H%M%S)-$$.db"
  log "Backing up SQLite database to $dest"
  if ! (
    cd "$APP_PATH" && node -e '
      const Database = require("better-sqlite3");
      const [src, dst] = process.argv.slice(1);
      (async () => {
        const db = new Database(src, { readonly: true, fileMustExist: true });
        try { await db.backup(dst); } finally { db.close(); }
        const check = new Database(dst, { fileMustExist: true });
        try {
          check.pragma("journal_mode = DELETE");
          if (check.pragma("quick_check", { simple: true }) !== "ok") {
            throw new Error("quick_check failed");
          }
        } finally { check.close(); }
      })().catch((err) => { console.error(err.message || err); process.exit(1); });
    ' "$DB_PATH" "$dest"
  ); then
    rm -f "$dest" "${dest}-wal" "${dest}-shm"
    log "ERROR: pre-release SQLite backup failed; live files unchanged"
    return 1
  fi
  chmod 600 "$dest" 2>/dev/null || true
  # Prune oldest backups beyond DB_BACKUP_KEEP
  # shellcheck disable=SC2012
  ls -1t "$DB_BACKUPS"/bingo-*.db 2>/dev/null | tail -n +"$((DB_BACKUP_KEEP + 1))" | while IFS= read -r old_db; do
    log "Pruning old DB backup: $old_db"
    rm -f "$old_db"
  done
}

backup_database || exit 1

mkdir -p "$RELEASES"
BACKUP="$(mktemp -d "$RELEASES/$(date +%Y%m%d-%H%M%S)-XXXXXX")"
for item in dist package.json package-lock.json; do
  if [[ -e "$APP_PATH/$item" ]]; then
    cp -a "$APP_PATH/$item" "$BACKUP/"
  fi
done
log "Backed up current release to $BACKUP"

health_check() {
  for _ in 1 2 3 4 5; do
    if curl -fsS --max-time 10 "$HEALTH_URL"; then
      return 0
    fi
    sleep 2
  done
  return 1
}

copy_release() {
  local source="$1"
  rsync -ac --delete "$source/dist/" "$APP_PATH/dist/" || return 1
  cp -a "$source/package.json" "$APP_PATH/" || return 1
  cp -a "$source/package-lock.json" "$APP_PATH/" || return 1
}

start_release() {
  # Functions called from an if/&& context cannot rely on Bash errexit.
  (cd "$APP_PATH" && npm ci --omit=dev --no-audit --no-fund) || return 1
  pm2 restart "$PM2_NAME" --update-env --kill-timeout 35000 --interpreter "$(command -v node)" || return 1
  health_check
}

if copy_release "$INCOMING" && start_release; then
  log "DEPLOY_OK: release healthy"
  if [[ -f "$APP_PATH/dist/server/src/cli/admin.js" && -d "$APP_PATH/node_modules/better-sqlite3" ]]; then
    log "Post-release stats:"
    (cd "$APP_PATH" && node dist/server/src/cli/admin.js stats) || log "WARN: post-release stats check failed (non-fatal)"
  fi
else
  log "DEPLOY_FAILED: install, restart, copy, or health check failed"
  pm2 logs "$PM2_NAME" --lines 80 --nostream || true
  if [[ ! -d "$BACKUP/dist" || ! -f "$BACKUP/package.json" || ! -f "$BACKUP/package-lock.json" ]]; then
    log "ROLLBACK_UNAVAILABLE: no complete previous release; manual recovery required"
    exit 2
  fi
  log "Rolling back to $BACKUP"
  if copy_release "$BACKUP" && start_release; then
    log "ROLLBACK_OK: previous release healthy; deployment still failed"
    rm -rf "$INCOMING"
    exit 1
  fi
  log "ROLLBACK_FAILED: service state unknown; manual recovery required; backup retained at $BACKUP"
  exit 2
fi

rm -rf "$INCOMING"
# shellcheck disable=SC2012
ls -1dt "$RELEASES"/*/ | tail -n +"$((KEEP + 1))" | while IFS= read -r old; do
  log "Pruning old release: $old"
  rm -rf "$old"
done
log "Done. Previous release backed up at: $(basename "$BACKUP") (kept last $KEEP)"
