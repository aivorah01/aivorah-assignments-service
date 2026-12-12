# Container for Google Cloud Run (also runs anywhere Docker does).
#
# Why this service needs its own Dockerfile: Word uploads are converted with
# headless Chrome (utils/browser.js), and Chrome needs system libraries and
# fonts that the plain Node buildpack image does not have. The other services
# deploy from source without one.
FROM node:22-bookworm-slim

# Chrome's runtime libraries, plus fonts so converted worksheets show Latin,
# Indian-language and other scripts instead of empty boxes.
RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates fonts-liberation fonts-noto-core fonts-noto-color-emoji \
      libasound2 libatk-bridge2.0-0 libatk1.0-0 libcairo2 libcups2 libdbus-1-3 \
      libdrm2 libexpat1 libfontconfig1 libgbm1 libglib2.0-0 libgtk-3-0 libnspr4 \
      libnss3 libpango-1.0-0 libpangocairo-1.0-0 libx11-6 libx11-xcb1 libxcb1 \
      libxcomposite1 libxdamage1 libxext6 libxfixes3 libxkbcommon0 libxrandr2 \
      libxrender1 libxshmfence1 libxss1 libxtst6 \
    && rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production
# Run as the image's unprivileged "node" user, who owns the app folder.
RUN mkdir /app && chown node:node /app
WORKDIR /app
USER node

# Install dependencies first so code-only changes reuse this layer. The
# postinstall script downloads Chrome into .cache/puppeteer (see
# .puppeteerrc.cjs), where utils/browser.js looks for it.
COPY --chown=node:node package.json package-lock.json .puppeteerrc.cjs ./
RUN npm ci --omit=dev && npm cache clean --force

COPY --chown=node:node . .

# Cloud Run sets PORT (8080); index.js reads it.
EXPOSE 8080
CMD ["node", "index.js"]
