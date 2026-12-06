FROM rclone/rclone:latest AS rclone

FROM node:22-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates tzdata \
 && rm -rf /var/lib/apt/lists/*
COPY --from=rclone /usr/local/bin/rclone /usr/local/bin/rclone

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY src ./src

ENV NODE_ENV=production \
    DATA_DIR=/data \
    RCLONE_CONFIG=/data/rclone/rclone.conf
VOLUME /data

CMD ["node", "src/index.js"]
