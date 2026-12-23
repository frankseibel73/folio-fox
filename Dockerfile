# Self-contained deploy: this file is all you need. The app's code is cloned
# from GitHub at build time and updated with `git pull` on every container start.
#
#   docker build -t folio-fox .
#   docker run -d --name folio-fox -p 8082:8000 -v /path/to/books:/library --restart unless-stopped folio-fox
#
# Restart the container to pick up the latest commit: docker restart folio-fox
# Set GIT_PULL=false to stay on the current checkout; REPO_URL / REPO_BRANCH to use a fork.
# Build from a local working copy instead of GitHub (from the repo folder):
#   docker build --build-arg REPO_URL= -t folio-fox .
#
# The library is the folder mapped to /library: every EPUB and PDF in it and its
# subfolders. Reading progress, Up next and settings are kept in /library/.folio-fox/.
# The container runs as user 1000 (node), which needs write access to the folder.
# Without a mapped folder the library is kept inside the container and is lost when
# it is removed. Set LIBRARY_DIR= (empty) to keep books in each browser instead.

FROM node:lts-slim

ARG REPO_URL=https://github.com/frankseibel73/folio-fox.git
ARG REPO_BRANCH=main

ENV REPO_URL=${REPO_URL} \
    REPO_BRANCH=${REPO_BRANCH} \
    GIT_PULL=true \
    PORT=8000 \
    SITE_DIR=/srv/site \
    LIBRARY_DIR=/library \
    NPM_CONFIG_UPDATE_NOTIFIER=false \
    NPM_CONFIG_FUND=false

RUN apt-get update \
 && apt-get install -y --no-install-recommends git ca-certificates \
 && rm -rf /var/lib/apt/lists/* \
 && mkdir -p /srv /library \
 && chown node:node /srv /library

COPY --chmod=755 <<'EOF' /usr/local/bin/start-folio-fox
#!/bin/sh
set -e
cd /srv

if [ -z "$REPO_URL" ]; then
  echo "REPO_URL is empty: using the source copied in at build time"
elif [ ! -d app/.git ]; then
  echo "Cloning $REPO_URL ($REPO_BRANCH)"
  rm -rf app
  git clone --depth 1 --branch "$REPO_BRANCH" "$REPO_URL" app
elif [ "$GIT_PULL" = "true" ]; then
  echo "Updating from $REPO_URL ($REPO_BRANCH)"
  if git -C app fetch --depth 1 origin "$REPO_BRANCH"; then
    git -C app reset --hard FETCH_HEAD
  else
    echo "WARNING: git fetch failed; starting with the existing checkout" >&2
  fi
fi
VERSION=$(git -C app rev-parse --short HEAD 2>/dev/null || echo local)
echo "Running commit $VERSION"

# Reinstall dependencies only when package-lock.json changes.
LOCK_HASH=$(sha256sum app/package-lock.json | cut -d' ' -f1)
if [ "$LOCK_HASH" != "$(cat .lock-hash 2>/dev/null)" ]; then
  echo "Installing dependencies"
  (cd app && npm ci --no-audit)
  echo "$LOCK_HASH" > .lock-hash
fi

# Rebuild only when the commit changes. Build into a new folder and swap it in,
# so a failed build keeps serving the previous version.
if [ "$VERSION" != "$(cat .site-version 2>/dev/null)" ] || [ ! -f site/index.html ]; then
  echo "Building $VERSION"
  rm -rf site.new
  if (cd app && npm run build -- --outDir /srv/site.new --emptyOutDir); then
    rm -rf site && mv site.new site
    echo "$VERSION" > .site-version
  elif [ -f site/index.html ]; then
    echo "WARNING: build failed; serving the previous build ($(cat .site-version))" >&2
  else
    echo "ERROR: build failed and there is no previous build to serve" >&2
    exit 1
  fi
fi

exec node app/serve.mjs
EOF

USER node
WORKDIR /srv

# Copied for local builds (REPO_URL empty); ignored when cloning from GitHub.
COPY --chown=node:node . /srv/local-src

# Pre-clone, install and build at image build time so the first start is fast and works offline.
RUN if [ -n "$REPO_URL" ]; then \
      git clone --depth 1 --branch "$REPO_BRANCH" "$REPO_URL" app; \
    else \
      mv local-src app; \
    fi \
 && rm -rf local-src \
 && (cd app && npm ci --no-audit && npm test && npm run build -- --outDir /srv/site --emptyOutDir) \
 && sha256sum app/package-lock.json | cut -d' ' -f1 > .lock-hash \
 && (git -C app rev-parse --short HEAD 2>/dev/null || echo local) > .site-version

EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=5s --start-period=120s \
  CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["start-folio-fox"]
