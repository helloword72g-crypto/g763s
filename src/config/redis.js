const Redis = require('ioredis');
const env = require('./env');
const logger = require('./logger');

// console.log alongside logger — Railway captures stdout directly, so this
// guarantees visibility even if the winston file transport has any issue.
console.log(`[redis] connecting to ${env.REDIS_URL.replace(/:[^:@]*@/, ':****@')}`);

const redis = new Redis(env.REDIS_URL, {
  maxRetriesPerRequest: 3,
  connectTimeout: 8000, // fail fast instead of hanging forever
  retryStrategy(times) {
    // Cap retries so a misconfigured/unreachable Redis doesn't retry forever
    // in total silence — after ~30s of failed attempts, stop and surface it.
    if (times > 8) {
      console.error('[redis] giving up after 8 connection attempts — check REDIS_URL.');
      return null; // stop retrying
    }
    return Math.min(times * 500, 3000);
  },
});

redis.on('error', (err) => {
  console.error(`[redis] error: ${err.message}`);
  logger.error(`[redis] ${err.message}`);
});
redis.on('connect', () => {
  console.log('[redis] connected successfully');
  logger.info('[redis] connected');
});

module.exports = redis;
