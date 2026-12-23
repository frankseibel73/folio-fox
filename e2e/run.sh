#!/bin/sh
# Builds the app and runs the end-to-end tests in Chromium, in a container:
#
#   sh e2e/run.sh                 all tests, desktop and phone
#   sh e2e/run.sh --project=phone only the phone-sized run
#   sh e2e/run.sh -g "contents"   only tests whose name matches
#
# The browser image (folio-fox-e2e) is built on first use from e2e/Dockerfile.
set -e
cd "$(dirname "$0")/.."

if ! docker image inspect folio-fox-e2e >/dev/null 2>&1; then
  docker build -t folio-fox-e2e e2e
fi

NODE_IMAGE=folio-fox-e2e exec sh dev.sh sh -c 'npm run build >/tmp/build.log 2>&1 || { cat /tmp/build.log; exit 1; }; npx playwright test "$@"' e2e "$@"
