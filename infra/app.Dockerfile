FROM node:22.22.0-bookworm-slim@sha256:dd9d21971ec4395903fa6143c2b9267d048ae01ca6d3ea96f16cb30df6187d94 AS source
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN mkdir /data && chown node:node /data
ENV NEXT_TELEMETRY_DISABLED=1

FROM source AS app
RUN npm run build && mkdir -p apps/web/.next/cache && chown -R node:node apps/web/.next/cache
ENV NODE_ENV=production
USER node
CMD ["npm","run","start"]

FROM source AS renderer
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/playwright
RUN npx playwright install --with-deps chromium && apt-get update && \
    apt-get install -y --no-install-recommends python3 python3-venv fonts-noto-cjk && \
    python3 -m venv /opt/pdf && /opt/pdf/bin/pip install --no-cache-dir pikepdf==10.0.2 pypdfium2==5.1.0 Pillow==12.2.0 && \
    rm -rf /var/lib/apt/lists/*
ENV PYTHON_BIN=/opt/pdf/bin/python
USER node
CMD ["npm","run","renderer"]
