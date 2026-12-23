# Browsers for the end-to-end tests: Node plus Playwright's Chromium and
# WebKit (WebKit checks the Safari fallback for the EPUB sandbox).
# Built by `sh e2e/run.sh`; keep the version in step with @playwright/test in package.json.
FROM node:lts-slim
ARG PLAYWRIGHT_VERSION=1.66.1
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
RUN npx -y playwright@${PLAYWRIGHT_VERSION} install --with-deps chromium webkit \
 && rm -rf /var/lib/apt/lists/* /root/.npm
