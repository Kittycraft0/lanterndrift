#!/bin/bash
# World and settings backups. Only changed data takes extra space.
#   backup.sh                      make a backup now
#   backup.sh list                 show the backups
#   backup.sh restore ID FOLDER    unpack a backup into FOLDER (never touches the live server)
set -u
cd "$(dirname "$0")/.." || exit 1
export RESTIC_REPOSITORY="$HOME/mcserver-backups" RESTIC_PASSWORD_FILE="$HOME/.config/mcserver-backup.key"
export RESTIC_CACHE_DIR="$HOME/.cache/restic" GOMAXPROCS=1
RESTIC="$HOME/.local/bin/restic"
SIGNAL=backups/.signal

case "${1:-now}" in
  list) exec "$RESTIC" snapshots --compact ;;
  restore) [ $# -eq 3 ] || { echo "Usage: backup.sh restore ID FOLDER"; exit 1; }
           exec "$RESTIC" restore "$2" --target "$3" ;;
  now) ;;
  *) sed -n '2,5p' "$0"; exit 1 ;;
esac

exec 9>"$HOME/.cache/mcserver-backup.lock"
flock -n 9 || { echo "A backup is already running"; exit 0; }

if [ ! -s "$RESTIC_PASSWORD_FILE" ]; then
  (umask 077; head -c 24 /dev/urandom | base64 > "$RESTIC_PASSWORD_FILE")
fi
[ -f "$RESTIC_REPOSITORY/config" ] || "$RESTIC" init -q || exit 1

FREE_MB=$(df -Pm "$HOME" | awk 'NR==2{print $4}')
if [ "$FREE_MB" -lt 2048 ]; then
  echo "Only ${FREE_MB} MB free: skipping the backup so the server does not run out of disk"; exit 1
fi

mkdir -p "$SIGNAL"
rm -f "$SIGNAL/request" "$SIGNAL/ready"
finish() { rm -f "$SIGNAL/request"; }   # the server starts saving again when this is gone
trap finish EXIT
if systemctl is-active -q mcserver; then
  touch "$SIGNAL/request"
  for _ in $(seq 60); do [ -e "$SIGNAL/ready" ] && break; sleep 1; done
  [ -e "$SIGNAL/ready" ] || echo "Warning: the server did not answer, so this backup may catch files mid-save"
fi

nice -n 15 ionice -c3 "$RESTIC" backup -q --tag auto \
  --exclude 'session.lock' --exclude 'plugins/.paper-remapped' --exclude 'libs' --exclude '*/cache' \
  --exclude 'node_modules' \
  world plugins config velocity disabled-plugins tools docs build_* ./*.yml ./*.json ./*.properties ./*.sh \
  ../lanterndrift-bridge
RESULT=$?
finish
[ $RESULT -eq 0 ] || { echo "Backup failed ($RESULT)"; exit $RESULT; }
nice -n 15 "$RESTIC" forget -q --keep-last 4 --keep-daily 7 --keep-weekly 4 --prune
echo "Backup finished. $(du -sh "$RESTIC_REPOSITORY" | cut -f1) used, $(df -Ph "$HOME" | awk 'NR==2{print $4}') free"
