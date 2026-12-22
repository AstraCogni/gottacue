#!/usr/bin/env bash
# Copyright (C) 2026 AstraCogni. SPDX-License-Identifier: AGPL-3.0-or-later. See LICENSE and NOTICE.
# Run every test suite and report a total.
#
# The build runs first so the css suite checks the sources that actually ship,
# and so a broken build fails loudly rather than being tested around.
#
# Usage:
#   ./run-tests.sh              # build, then run everything
#   ./run-tests.sh --no-build   # run against the tree as it stands
#
# Every suite here is pure node — no jsdom, no npm install, no package.json.
# That is deliberate: all the load-bearing logic lives behind an injection seam
# (Layout.setMeasure, the Clock's `now` parameter, stubbed globals in the
# transport suite), so the DOM is never needed to test it.

set -uo pipefail
cd "$(dirname "$0")"

if [[ "${1:-}" != "--no-build" ]]; then
  python3 build.py >/dev/null || { echo "build failed"; exit 1; }
fi

SUITES=(script aligner follow voice clock layout transport keys touch persist slate prompts css measure phone)

total=0
failed=0

for t in "${SUITES[@]}"; do
  out=$(timeout 180 node "test/$t.test.js" 2>&1)
  code=$?

  line=$(grep -E '[0-9]+ passed' <<<"$out" | tail -1)
  pass=$(grep -oE '^ *[0-9]+' <<<"$line" | tr -d ' ')
  total=$((total + ${pass:-0}))

  if [[ $code -ne 0 ]]; then
    printf '  %-10s \033[31m%s\033[0m\n' "$t" "${line:-crashed}"
    grep -E '^\s+✗' <<<"$out" | sed 's/^/      /'
    failed=$((failed + 1))
  else
    printf '  %-10s \033[32m%s\033[0m\n' "$t" "${line:-no result}"
  fi
done

echo
if [[ $failed -gt 0 ]]; then
  printf '\033[31m%d suite(s) failed\033[0m — %d checks passed\n' "$failed" "$total"
  exit 1
fi
printf '\033[32m%d checks passed\033[0m\n' "$total"
