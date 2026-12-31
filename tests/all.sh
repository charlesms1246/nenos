#!/bin/bash
# Every test that needs only Node, the Solana node and a browser. One line for each suite; ends with an error if one fails or says nothing.
#   CHROMIUM=<Chromium-based browser> tests/all.sh
# Needs the program built with the test-mint feature, and the internet the first time. Builds the website first, so do not run it next to a site served from apps/web.
# Suites in one group run side by side and share no port. The next group waits for all of them.
set -uo pipefail
cd -P "$(dirname "$0")/.." # the type check takes a linked folder for a second copy
[ -x "${CHROMIUM:-}" ] || { echo "CHROMIUM must name a Chromium-based browser" >&2; exit 1; }
for made in target/deploy/nenos.so target/idl/nenos.json; do [ -f "$made" ] || { echo "$made is missing: run anchor build -- --features test-mint" >&2; exit 1; }; done
[ -d tests/program/node_modules ] || (cd tests/program && npm ci --silent) || exit 1 # one card service test uses its packages
LOGS="$(mktemp -d "${TMPDIR:-/tmp}/nenos-tests.XXXXXX")"
echo "Full output: $LOGS"
wanted=0

# Runs a command in a folder. A test suite must also say that at least one test passed.
#   run suite|step <name> <folder> <command>...
run() {
  local kind="$1" name="$2" dir="$3"; shift 3
  wanted=$((wanted + 1))
  (
    log="$LOGS/${name//[ \/]/-}.log" began=$SECONDS result=failed
    if (cd "$dir" && "$@") > "$log" 2>&1; then result=ok; fi
    passed="$(sed -nE 's/^(#|ℹ) pass ([0-9]+)$/\2/p' "$log" | tail -1)"
    if [ "$kind" = suite ] && [ "$result" = ok ] && [ "${passed:-0}" -eq 0 ]; then result="no result"; fi
    printf '%-9s  %-26s %4s s  %s\n' "$result" "$name" $((SECONDS - began)) "${passed:+$passed passed}"
    if [ "$result" = ok ]; then echo ok >> "$LOGS/passed"; else grep -E '^ *(not ok|✖)|error TS' "$log" | head -20; fi
  ) &
}

for package in packages/client apps/card-service apps/alarm apps/owner-tool apps/demo apps/web; do run step "check $package" $package npm run -s check; done
wait
run step "build website" apps/web npm run -s build
wait

run suite "client" packages/client npm test
run suite "tests/client" . node --test tests/client/*.test.ts
run suite "stand-in" . node --test tests/fake-vibed/*.test.mjs
run suite "card-service" apps/card-service npm test
run suite "alarm" apps/alarm npm test
run suite "owner-tool" apps/owner-tool npm test
run suite "tests/owner-tool" . node --test tests/owner-tool/*.test.ts
run suite "demo" apps/demo npm test
run suite "web" apps/web npm test
wait

run suite "web e2e" apps/web npm run e2e
run suite "card-service live" apps/card-service npm run test:live
wait

run suite "tests/card-service" . node --test tests/card-service/*.test.ts
run suite "tests/alarm" . node --test tests/alarm/*.test.ts
run suite "demo live" apps/demo npm run test:live
wait

for name in attack features trial until; do run suite "tests/web $name" . node --test tests/web/$name.test.ts; done
run suite "tests/demo" . node --test tests/demo/*.test.ts
wait

for name in keyboard removal restart; do run suite "tests/web $name" . node --test tests/web/$name.e2e.ts; done
if [ "$(uname)" = Darwin ] && command -v swift >/dev/null; then run suite "tests/web webkit" . node --test tests/web/webkit.e2e.ts; else echo "skipped    tests/web webkit: needs a Mac with Xcode's tools"; fi
wait

passed="$(grep -c . "$LOGS/passed" 2>/dev/null)"
echo "${passed:-0} of $wanted passed"
[ "${passed:-0}" -eq "$wanted" ]
