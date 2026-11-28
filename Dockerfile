# Playwright's image ships Chromium plus every system library it needs.
# Keep this tag in step with the exact "playwright" version in apps/server/package.json, or you get "browser not found".
FROM mcr.microsoft.com/playwright:v1.65.1-noble

WORKDIR /app
ENV PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
# Newer Node images no longer bundle corepack, so install pnpm with npm directly.
RUN npm install -g pnpm@10.28.0

# Install deps first (cached unless a manifest changes).
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/
RUN pnpm install --frozen-lockfile

COPY . .
RUN pnpm build

# Hugging Face Spaces runs the container as user ID 1000 (not root): give it a writable log folder and HOME.
# Harmless on Railway and other hosts, which run it as root.
RUN mkdir -p /app/logs && chmod 777 /app/logs

ENV NODE_ENV=production \
    PORT=8080 \
    HEADLESS=true \
    LOG_DIR=/app/logs \
    HOME=/tmp
EXPOSE 8080
# One process serves the web app, the WebSocket and /health.
CMD ["node", "apps/server/dist/src/index.js"]
