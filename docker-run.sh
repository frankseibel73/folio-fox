#!/bin/sh
# Builds Folio Fox and (re)starts it as the container "folio-fox".
#
#   sh docker-run.sh            build the image if needed, then start the container
#   sh docker-run.sh --build    rebuild the image first (after changing the Dockerfile)
#   sh docker-run.sh --local    build from this folder instead of GitHub, then start
#
# LIBRARY sets the host folder with the books (default ./library next to this script).
# User 1000 in the container needs write access to it.
#
# Code-only updates don't need a rebuild: `docker restart folio-fox` pulls the latest
# commit and rebuilds the app inside the container (not with --local).
set -e
cd "$(dirname "$0")"

NAME=folio-fox
IMAGE=folio-fox
REPO=https://github.com/frankseibel73/folio-fox.git#main
PORT=${PORT:-8082}
LIBRARY=${LIBRARY:-$(pwd)/library}
mkdir -p "$LIBRARY"

if [ "$1" = "--local" ]; then
  docker build --build-arg REPO_URL= -t "$IMAGE" .
  GIT_PULL=false
elif [ "$1" = "--build" ] || ! docker image inspect "$IMAGE" >/dev/null 2>&1; then
  docker build -t "$IMAGE" "$REPO"
fi

docker rm -f "$NAME" >/dev/null 2>&1 || true

docker run -d \
  --name "$NAME" \
  -p "$PORT:8000" \
  -v "$LIBRARY:/library" \
  -e GIT_PULL="${GIT_PULL:-true}" \
  --restart unless-stopped \
  "$IMAGE"

IP=$(hostname -I 2>/dev/null | cut -d' ' -f1)
echo "Started $NAME: http://${IP:-localhost}:$PORT"
