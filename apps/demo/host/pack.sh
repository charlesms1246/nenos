#!/bin/bash
# Packs the last commit and a fresh build of its website for setup.sh.
#   pack.sh [file]      apps/demo/dist/app.tgz when left out
# It builds in a folder of its own, so no local setting gets in and a website that runs from apps/web is not disturbed.
set -euo pipefail
cd "$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
OUT="${1:-apps/demo/dist/app.tgz}"
git diff --quiet HEAD -- || { echo "Commit or undo these changes first:" >&2; git diff --stat HEAD -- >&2; exit 1; }
mkdir -p "$(dirname "$OUT")"

WORK="$(mktemp -d "${TMPDIR:-/tmp}/nenos-pack.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT
git archive HEAD | tar x -C "$WORK"
(cd "$WORK" && npx --yes pnpm@9.15.0 install --frozen-lockfile --ignore-scripts && npx --yes pnpm@9.15.0 -r run check && cd apps/web && env -u NODE_ENV NEXT_TELEMETRY_DISABLED=1 node_modules/.bin/next build) >&2

# Without these settings a Mac adds files of its own.
COPYFILE_DISABLE=1 tar czf "$OUT.new" --no-xattrs --exclude node_modules --exclude ./apps/web/.next/cache --exclude '*.md' --exclude '.env*' -C "$WORK" .
LIST="$(tar tzf "$OUT.new")"
if grep -E '(^|/)(\.env|keys/|\._)|\.(md|pem|db)$|-keypair\.json$|/node_modules/' <<< "$LIST" >&2; then echo "These must not be in the pack" >&2; rm "$OUT.new"; exit 1; fi
for need in tests/fake-vibed/server.mjs apps/web/.next/BUILD_ID pnpm-lock.yaml; do grep -qx "./$need" <<< "$LIST" || { echo "$need is missing" >&2; rm "$OUT.new"; exit 1; }; done
mv "$OUT.new" "$OUT"
echo "$OUT  $(du -h "$OUT" | cut -f1)  $(git rev-parse --short HEAD)"
