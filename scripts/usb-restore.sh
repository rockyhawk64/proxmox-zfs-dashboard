#!/bin/sh
# ZFS Dashboard: copies a folder or file out of a USB backup into a new folder in a dataset.
#   usb-restore.sh <backup dataset folder> <path inside it, or .> <destination dataset mountpoint> <new folder name>
# Nothing that already exists is changed: the copy always goes into a new folder.
set -eu
src="$1"; rel="$2"; destroot="$3"; base="$4"
root=$(dirname "$(dirname "$src")")
backup=$(basename "$(dirname "$src")")

status() { # state text [extra json]
  t=$(printf '%s' "$2" | sed 's/\\/\\\\/g; s/"/\\"/g')
  printf '{"kind":"restore","state":"%s","time":%s,"text":"%s","backup":"%s"%s}\n' "$1" "$(date +%s)" "$t" "$backup" "${3:-}" > "$root/.status.tmp"
  mv "$root/.status.tmp" "$root/.status"
}
trap 'rc=$?; if [ $rc -ne 0 ]; then status failed "Restore failed (exit $rc). Details: journalctl -u zfs-dashboard-usb-restore"; fi' EXIT

target="$destroot/$base"
n=2
while [ -e "$target" ]; do target="$destroot/$base-$n"; n=$((n + 1)); done
mkdir -p "$target"
status running "Restoring"
: > "$root/.progress"
if [ "$rel" = "." ]; then
  rsync -aHAX --numeric-ids --no-inc-recursive --info=progress2 "$src/" "$target/" > "$root/.progress"
else
  # -R keeps the path below the "./" marker, so the restored item sits in its original folders.
  rsync -aHAXR --numeric-ids --no-inc-recursive --info=progress2 "$src/./$rel" "$target/" > "$root/.progress"
fi
# Give the restored files the same owner as the dataset's own folder, so shares can use them.
chown -R --reference="$destroot" "$target"
rm -f "$root/.progress"
t=$(printf '%s' "$target" | sed 's/\\/\\\\/g; s/"/\\"/g')
status done "Restored" ",\"target\":\"$t\""
