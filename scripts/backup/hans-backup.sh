#!/usr/bin/env bash
# Hans nightly backup: database, config files and uploads to an encrypted Google Drive folder.
#
# Installed on the VPS as /usr/local/sbin/hans-backup.sh (root:root, 700) and run by
# hans-backup.timer at 03:00 Asia/Manila. Needs the rclone remote "gcrypt" (crypt over
# gdrive:hans-backups) in root's rclone config. See scripts/backup/README.md.
#
#   hans-backup.sh               run a backup (output goes to /var/log/hans-backup.log)
#   hans-backup.sh --test-email  send a test alert email and exit
#
# Drive layout (inside the encrypted remote):
#   daily/<stamp>/myapp_db.dump      pg_dump custom format, one per night, kept 30 days
#   daily/<stamp>/config.tar.gz      .env files, nginx and systemd units, kept 30 days
#   files/uploads, files/public      mirror of the API's upload folders
#   files-changed/<stamp>/...        files that the mirror replaced or deleted that night, kept 30 days
# On the server, /var/backups/hans/<stamp> keeps the last 7 nights of dumps and configs.

set -Eeuo pipefail
umask 077

ALERT_TO="contact.rogueglobalsolutions@gmail.com"
API_DIR="/srv/hans-mobile-api"
STORE_ENV="/srv/hans-web/apps/store/.env.production"
DB_NAME="myapp_db"
LOCAL_ROOT="/var/backups/hans"
REMOTE="gcrypt:"
KEEP_LOCAL_DAYS=7
KEEP_REMOTE_DAYS=30
LOG="/var/log/hans-backup.log"

STAMP="$(date -u +%Y-%m-%d_%H%M)"
DAY_DIR="$LOCAL_ROOT/$STAMP"
CURRENT_STEP="start"

# Reads one KEY=value from the API's .env without sourcing the file.
env_value() {
  grep -E "^$1=" "$API_DIR/.env" | tail -n1 | cut -d= -f2- | sed -e "s/^[\"']//" -e "s/[\"']$//" || true
}

# Sends a plain-text email through the same SMTP account the API uses (STARTTLS, port 587 by default).
send_mail() {
  local subject="$1" body="$2" host port user pass from from_addr msg
  host="$(env_value SMTP_HOST)"
  port="$(env_value SMTP_PORT)"; port="${port:-587}"
  user="$(env_value SMTP_USER)"
  pass="$(env_value SMTP_PASS)"
  from="$(env_value EMAIL_FROM)"; from="${from:-$user}"
  from_addr="$(grep -oE '[^<> ]+@[^<> ]+' <<<"$from" | head -n1 || true)"
  if [[ -z "$host" || -z "$user" || -z "$from_addr" ]]; then
    echo "alert email skipped: SMTP settings missing in $API_DIR/.env"
    return 0
  fi
  msg="$(mktemp)"
  printf 'From: %s\r\nTo: %s\r\nSubject: %s\r\nDate: %s\r\n\r\n%s\r\n' \
    "$from" "$ALERT_TO" "$subject" "$(date -R)" "$body" >"$msg"
  curl -sS --max-time 60 --url "smtp://$host:$port" --ssl-reqd \
    --mail-from "$from_addr" --mail-rcpt "$ALERT_TO" --user "$user:$pass" \
    --upload-file "$msg" || echo "alert email failed"
  rm -f "$msg"
}

if [[ "${1:-}" == "--test-email" ]]; then
  send_mail "[Hans backup] test email from $(hostname)" "If you can read this, backup alerts will reach $ALERT_TO."
  echo "Test email sent to $ALERT_TO (check spam too)."
  exit 0
fi

exec >>"$LOG" 2>&1
echo "=== $(date -u '+%F %T') UTC backup $STAMP ==="

on_error() {
  local code=$?
  trap - ERR
  echo "FAILED at step: $CURRENT_STEP (exit $code)"
  send_mail "[Hans backup] FAILED on $(hostname) - $STAMP" \
"The nightly backup failed at step: $CURRENT_STEP (exit code $code).

Last lines of $LOG:
$(tail -n 30 "$LOG")"
  exit "$code"
}
trap on_error ERR

exec 9>/run/hans-backup.lock
if ! flock -n 9; then
  echo "another backup is still running; skipped"
  exit 0
fi

mkdir -p "$DAY_DIR"

CURRENT_STEP="database dump"
(cd /tmp && runuser -u postgres -- pg_dump -Fc "$DB_NAME") >"$DAY_DIR/$DB_NAME.dump"

CURRENT_STEP="database dump check"
pg_restore --list "$DAY_DIR/$DB_NAME.dump" >/dev/null

CURRENT_STEP="config archive"
config_paths=("$API_DIR/.env" /etc/nginx/conf.d)
for extra in "$STORE_ENV" /etc/systemd/system/hans-*.service /etc/systemd/system/hans-*.timer; do
  if [[ -f "$extra" ]]; then config_paths+=("$extra"); fi
done
# Relative paths from / so tar has no "Removing leading /" notice to print.
tar -C / -czf "$DAY_DIR/config.tar.gz" "${config_paths[@]#/}"

CURRENT_STEP="upload tonight's dump and configs"
rclone copy "$DAY_DIR" "${REMOTE}daily/$STAMP" --log-level NOTICE

CURRENT_STEP="mirror uploads"
for folder in uploads public; do
  if [[ -d "$API_DIR/$folder" ]]; then
    # --links keeps symlinks (e.g. product folders that point at another folder) as .rclonelink files.
    rclone sync "$API_DIR/$folder" "${REMOTE}files/$folder" --links \
      --backup-dir "${REMOTE}files-changed/$STAMP/$folder" --log-level NOTICE
  fi
done

CURRENT_STEP="remove old local backups"
find "$LOCAL_ROOT" -mindepth 1 -maxdepth 1 -type d -mtime +"$KEEP_LOCAL_DAYS" -exec rm -rf {} +

# Old remote folders are found by the date in their name, not by file times: a file moved
# into files-changed keeps its original (possibly years-old) modification time.
CURRENT_STEP="remove old Drive backups"
cutoff="$(date -u -d "-$KEEP_REMOTE_DAYS days" +%Y-%m-%d)"
for base in daily files-changed; do
  dirs="$(rclone lsf --dirs-only "${REMOTE}$base" 2>/dev/null || true)"
  for dir in $dirs; do
    dir="${dir%/}"
    if [[ "$dir" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2} && "${dir:0:10}" < "$cutoff" ]]; then
      echo "removing ${REMOTE}$base/$dir"
      rclone purge "${REMOTE}$base/$dir"
    fi
  done
done

CURRENT_STEP="done"
size="$(du -sh "$DAY_DIR" | cut -f1)"
echo "OK: $DAY_DIR ($size) uploaded to ${REMOTE}daily/$STAMP"

# A short "still alive" email every Monday (Manila time), so a silent stop gets noticed.
if [[ "$(TZ=Asia/Manila date +%u)" == "1" ]]; then
  send_mail "[Hans backup] OK - weekly check" \
"Last night's backup finished: $STAMP, database and configs $size.
Server copies: $(ls -1 "$LOCAL_ROOT" | wc -l) nights in $LOCAL_ROOT."
fi
