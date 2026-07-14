const redis = require('../../config/redis');
const logger = require('../../config/logger');

const WINDOW_SECONDS = 10;
const MAX_ACTIONS = 8; // max messages/callbacks per window

/**
 * Simple sliding-window rate limiter keyed by Telegram user ID.
 * Protects against message-flood spam / bot abuse.
 *
 * IMPORTANT: if Redis is slow or unreachable, this must never permanently
 * block the bot — every request here fails open (lets the message through)
 * after a short timeout rather than hanging forever.
 */
function rateLimit() {
  return async (ctx, next) => {
    const id = ctx.from?.id;
    if (!id) return next();

    try {
      const key = `ratelimit:${id}`;
      const count = await Promise.race([
        redis.incr(key),
        new Promise((_, reject) => setTimeout(() => reject(new Error('redis timeout')), 3000)),
      ]);

      if (count === 1) {
        await redis.expire(key, WINDOW_SECONDS).catch(() => {});
      }

      if (count > MAX_ACTIONS) {
        // Silently drop rather than replying, to avoid amplifying a flood.
        return;
      }
    } catch (err) {
      // Redis unavailable/slow — fail open so a Redis outage never takes
      // the whole bot down. Just skip rate-limiting for this message.
      logger.error(`[rateLimit] skipping due to error: ${err.message}`);
    }

    return next();
  };
}

module.exports = { rateLimit };
