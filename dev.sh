#!/bin/sh
# Runs a command in a Node container with this folder mounted, so Node doesn't
# have to be installed on the host:
#
#   sh dev.sh npm install      install dependencies (kept in a Docker volume)
#   sh dev.sh npm test         run the tests
#   sh dev.sh npm run build    type-check and build into dist/
#   sh dev.sh npm run dev      dev server on http://localhost:5173
#   sh dev.sh npm run preview  serve the built dist/ on http://localhost:4173
#
# Set NODE_IMAGE to use another image (default node:lts-slim).
set -e
cd "$(dirname "$0")"
export MSYS_NO_PATHCONV=1   # stop Git Bash on Windows from rewriting /app paths

IMAGE=${NODE_IMAGE:-node:lts-slim}
OPTS="--rm --init"
[ -t 0 ] && [ -t 1 ] && OPTS="$OPTS -it"

if HERE=$(pwd -W 2>/dev/null); then
  # Windows (Git Bash): a bind-mounted node_modules is very slow, so keep it in a volume.
  OPTS="$OPTS -v folio-fox-node-modules:/app/node_modules -v folio-fox-npm-cache:/root/.npm"
else
  # Linux / macOS: run as the host user so created files aren't owned by root.
  HERE=$(pwd)
  OPTS="$OPTS --user $(id -u):$(id -g) -e HOME=/tmp"
fi

case "$*" in
  "npm run dev"*)     OPTS="$OPTS -p ${DEV_PORT:-5173}:5173" ;;
  "npm run preview"*) OPTS="$OPTS -p ${PREVIEW_PORT:-4173}:4173" ;;
esac

# shellcheck disable=SC2086
exec docker run $OPTS -v "$HERE:/app" -w /app "$IMAGE" "$@"
