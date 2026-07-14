# StakeDX USDT Bot

Telegram bot for a USDT → INR selling platform. **Everything — customer flow AND admin
management — happens inside Telegram.** There's no separate website, dashboard, or REST API to
deploy or secure; the bot itself is the whole product.

> **Deploying to Railway?** Skip to [RAILWAY.md](./RAILWAY.md) for exact steps.

## What's included

**Customer side (Telegraf bot, English/Hindi):**
- Sell flow: amount → network (TRC20/ERC20) → tiered rate preview → order → wallet address →
  TXID submission → UPI/bank payout details
- Order tracking, order history, live rates, FAQ, support
- Order status notifications pushed automatically as an admin updates status

**Admin side — all via Telegram commands, restricted to `ADMIN_TELEGRAM_IDS`:**
- `/admin` — opens an inline-button panel: Stats, Orders, Rates, Promo Codes, Export
- `/orders` or `/order <orderNumber>` — search/browse orders, tap buttons to approve, reject,
  hold, or advance status (Telegram sends the user a notification automatically)
- `/setrate <min> <max|0> <rate>` — add/update a rate tier (0 for max = unlimited)
- `/promo <code> <bonus%> [maxUses] [expiryDays]` — create a promo code
- `/promolist` — list promo codes
- `/export` — sends a CSV of all orders as a Telegram file
- `/broadcast <message>` — message every user
- `/maintenance on|off` — pause the bot for everyone except admins

**Backend:**
- Postgres (via Prisma) + Redis (rate cache, spam rate-limiting, captcha, maintenance flag)
- Order status state machine with legal-transition guards
- Full audit log table (every order/status change is recorded)
- Referral codes (auto-generated per user), math captcha for new users, sliding-window
  spam rate-limiter
- Daily analytics summary pushed to admins via cron, nightly Postgres backup script

## Scoped out / stubbed for later

- **On-chain TXID verification** — TXID format is validated, but confirming the transfer
  actually landed on-chain needs TronGrid/Etherscan API keys from you.
- **PDF receipts / KYC upload** — not wired in; straightforward to add once you want them.

## 1. Install

```bash
cd stakedx-usdt-bot
cp .env.example .env   # fill in BOT_TOKEN, wallets, admin Telegram IDs
npm install
```

## 2. Local development

```bash
npx prisma generate
npx prisma db push
npm run dev
```

Default rate tiers are created automatically on first startup — no separate seed step needed.

## 3. Run with Docker (local)

```bash
docker compose up -d --build
```

## 4. Telegram bot setup

1. Create a bot via [@BotFather](https://t.me/BotFather), copy the token into `BOT_TOKEN`.
2. Get your numeric Telegram ID from [@userinfobot](https://t.me/userinfobot), set it as
   `ADMIN_TELEGRAM_IDS` (comma-separated for multiple admins).
3. Leave `BOT_WEBHOOK_URL` empty — long-polling is simplest and works great at any volume you're
   likely to hit early on.

## 5. Using the admin panel

Once the bot is running, DM it from an admin account and send `/admin`. Everything — orders,
rates, promos, exports, broadcasts — is accessible from there. No password, no login screen —
access is controlled purely by whether your Telegram ID is in `ADMIN_TELEGRAM_IDS`.

## 6. Folder structure

```
src/
  bootstrap.js    Auto-creates default rate tiers/settings on first startup (no manual seed)
  bot/            Telegraf bot: scenes, handlers (customer + admin), keyboards, i18n
  services/       Shared business logic (orders, rates, users, notifications, audit)
  config/         env, Prisma client, Redis client, logger
  jobs/           node-cron scheduled tasks (analytics, backup, cache refresh)
prisma/
  schema.prisma   Full DB schema
  seed.js         Optional manual seed script (not required — see src/bootstrap.js, which
                  auto-creates defaults on first startup)
scripts/backup.sh Nightly pg_dump (wire your own S3/GCS upload)
```

## 7. Production checklist

- [ ] Set real company wallet addresses (`WALLET_TRC20`, `WALLET_ERC20`)
- [ ] Double-check `ADMIN_TELEGRAM_IDS` — anyone with a listed ID has full admin access
- [ ] Wire on-chain TXID verification before trusting orders fully
- [ ] Point `scripts/backup.sh` at real off-site storage
