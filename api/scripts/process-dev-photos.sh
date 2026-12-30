#!/usr/bin/env bash
# Stands in for process-listing-photo locally, which the dev server has no S3 or scanner to trigger:
# publishes every upload waiting in quarantine and adds it to its listing in the local DB.
# Run it with `npm run dev:photos:process` while `npm run dev:all` is up.
set -euo pipefail
shopt -s nullglob

# The dev server keeps uploads under Node's os.tmpdir()
dir="${TMPDIR:-/tmp}"
dir="${dir%/}/tenant-access-dev-photos"

count=0
for file in "$dir"/quarantine/*/*; do
  uid=$(basename "$(dirname "$file")")
  id=$(basename "${file%.*}")
  key="photos/$uid/$id.webp"
  mkdir -p "$dir/photos/$uid"
  mv "$file" "$dir/$key"
  docker exec tenant-access-dev-db psql -q -U tenantadmin -d tenantaccess -c \
    "UPDATE listings SET photo_keys = array_append(photo_keys, '$key') WHERE uid = $uid"
  echo "Published $key"
  count=$((count + 1))
done

echo "Processed $count photo(s)"
