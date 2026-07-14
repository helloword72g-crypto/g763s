FROM node:20-slim

# Alpine's musl libc has known, persistent OpenSSL-detection problems with
# Prisma's engines (even after installing openssl on Alpine). Debian-slim
# uses glibc and doesn't have this issue -- this is the officially
# recommended workaround.
RUN apt-get update -y && apt-get install -y --no-install-recommends openssl ca-certificates \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Install dependencies first for better layer caching
COPY package.json package-lock.json* ./
RUN npm install --omit=dev

COPY prisma ./prisma
RUN npx prisma generate

COPY . .

RUN mkdir -p logs backups

# No EXPOSE — this is a background worker (Telegram long-polling), not a
# web service. Railway doesn't need a listening port for this.

CMD ["sh", "-c", "npx prisma db push --accept-data-loss --skip-generate && node src/index.js"]
