#!/bin/sh
# ZFS Dashboard: re-reads every file in one backup and compares it with the checksum saved
# when the backup was made.   usb-verify.sh <backup folder>
set -u
dir="$1"
root=$(dirname "$dir")
name=$(basename "$dir")

status() { # state text [done total]
  printf '{"kind":"check","state":"%s","time":%s,"text":"%s","done":%s,"total":%s,"backup":"%s"}\n' \
    "$1" "$(date +%s)" "$2" "${3:-0}" "${4:-0}" "$name" > "$root/.status.tmp"
  mv "$root/.status.tmp" "$root/.status"
}

total=$(cat "$dir"/*.sha256 2>/dev/null | wc -l)
checked=0; failed=0
status running "Checking" 0 "$total"
for m in "$dir"/*.sha256; do
  [ -f "$m" ] || continue
  folder="${m%.sha256}"
  # One line per file ("name: OK" or "name: FAILED…"); progress is written every 500 files.
  out=$(cd "$folder" && sha256sum -c "$m" 2>/dev/null | awk -v start="$checked" -v total="$total" -v st="$root/.status" -v nm="$name" -v now="$(date +%s)" '
    { n++; if ($NF != "OK") f++
      if (n % 500 == 0) { printf "{\"kind\":\"check\",\"state\":\"running\",\"time\":%d,\"text\":\"Checking\",\"done\":%d,\"total\":%d,\"backup\":\"%s\"}\n", now, start + n, total, nm > st; close(st) } }
    END { printf "%d %d", n, f }')
  checked=$((checked + ${out% *})); failed=$((failed + ${out#* }))
done
printf '{"checked":%s,"files":%s,"failed":%s}\n' "$(date +%s)" "$checked" "$failed" > "$dir/verify.json"
status done "Check finished" "$checked" "$total"
