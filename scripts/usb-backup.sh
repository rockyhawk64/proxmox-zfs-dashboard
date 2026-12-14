#!/bin/sh
# ZFS Dashboard: copies datasets onto a USB backup drive as a new dated folder.
#   usb-backup.sh <drive mountpoint> <dataset>...
# Each dataset is copied from a temporary snapshot. Files that haven't changed since the
# previous backup are hard links to it, so every folder is complete but only new or changed
# files take space. A checksum list per dataset lets the Check action find damage later.
set -eu
dest="$1"; shift
root="$dest/backups"
mkdir -p "$root"

status() { # state text [done total]
  t=$(printf '%s' "$2" | sed 's/\\/\\\\/g; s/"/\\"/g')
  printf '{"kind":"backup","state":"%s","time":%s,"text":"%s","done":%s,"total":%s}\n' \
    "$1" "$(date +%s)" "$t" "${3:-0}" "${4:-0}" > "$root/.status.tmp"
  mv "$root/.status.tmp" "$root/.status"
}
trap 'rc=$?; if [ $rc -ne 0 ]; then status failed "Backup failed (exit $rc). Details: journalctl -u zfs-dashboard-usb-backup"; fi' EXIT

command -v rsync >/dev/null || { status failed "rsync is not installed. Run: apt install rsync"; exit 1; }
rm -rf "$root"/*.partial
stamp=$(date +%Y-%m-%d_%H%M%S)
prev=$(ls -1d "$root"/[0-9]*_[0-9]* 2>/dev/null | grep -v '\.partial$' | tail -n 1 || true)
new="$root/$stamp.partial"
mkdir -p "$new"
total=$#; i=0; changed=0; added=0; list=""

for ds in "$@"; do
  mp=$(zfs get -H -o value mountpoint "$ds")
  folder=$(printf '%s' "$ds" | tr '/' '_')
  snap="zfs-dashboard-usb"
  status running "Copying $ds" "$i" "$total"
  : > "$root/.progress"
  zfs destroy "$ds@$snap" 2>/dev/null || true
  zfs snapshot "$ds@$snap"
  link=""
  if [ -n "$prev" ] && [ -d "$prev/$folder" ]; then link="--link-dest=$prev/$folder"; fi
  rsync -aHAX --numeric-ids --no-inc-recursive --info=progress2 $link \
    --log-file="$new/.log" --log-file-format='FILE:%n' \
    "$mp/.zfs/snapshot/$snap/" "$new/$folder/" > "$root/.progress"
  zfs destroy "$ds@$snap"

  status running "Recording checksums for $ds" "$i" "$total"
  sed -n 's/^.*\] FILE://p' "$new/.log" | grep -v '/$' > "$new/.changed" || true
  rm -f "$new/.log"
  (cd "$new/$folder" && find . -type f -printf '%P\n') > "$new/.all"
  if [ -n "$prev" ] && [ -f "$prev/$folder.sha256" ]; then
    # Unchanged files keep last time's checksum; deleted files drop out.
    awk 'FILENAME == ARGV[1] { c[$0] = 1; next } FILENAME == ARGV[2] { a[$0] = 1; next }
         { p = substr($0, 67); if ((p in a) && !(p in c)) print }' \
      "$new/.changed" "$new/.all" "$prev/$folder.sha256" > "$new/$folder.sha256"
  else
    : > "$new/$folder.sha256"
    cp "$new/.all" "$new/.changed"
  fi
  (cd "$new/$folder" && tr '\n' '\0' < "$new/.changed" | xargs -0 -r sha256sum -- >> "$new/$folder.sha256")
  n=$(wc -l < "$new/.changed")
  b=$(cd "$new/$folder" && tr '\n' '\0' < "$new/.changed" | xargs -0 -r stat -c %s -- | awk '{ s += $1 } END { printf "%d", s }')
  changed=$((changed + n)); added=$((added + ${b:-0}))
  list="$list\"$ds\","
  i=$((i + 1))
done

rm -f "$new/.changed" "$new/.all" "$root/.progress"
printf '{"finished":%s,"datasets":[%s],"changed":%s,"added":%s}\n' "$(date +%s)" "${list%,}" "$changed" "$added" > "$new/info.json"
mv "$new" "$root/$stamp"
status done "Backup finished" "$total" "$total"
