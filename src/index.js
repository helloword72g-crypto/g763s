// Catch anything that would otherwise fail silently — always visible in
// Railway's Deploy Logs since these go straight to stdout/stderr.
process.on('unhandledRejection', (reason) => {
  console.error('[fatal] Unhandled rejection:', reason);
});
process.on('uncaughtException', (err) => {
  console.error('[fatal] Uncaught exception:', err);
});

console.log('[boot] process starting...');

const env = require('./config/env');
console.log('[boot] env loaded OK');

const logger = require('./config/logger');
console.log('[boot] logger loaded OK');

const { ensureDefaultData } = require('./bootstrap');
console.log('[boot] bootstrap module loaded OK');

const bot = require('./bot');
console.log('[boot] bot module loaded OK (Telegraf instance created)');

const { scheduleJobs } = require('./jobs');
console.log('[boot] jobs module loaded OK');

async function main() {
  console.log('[boot] ensuring default rate tiers exist...');
  await ensureDefaultData();

  console.log('[boot] calling bot.launch()...');

  const launchWithTimeout = async () => {
    const launchPromise = env.BOT_WEBHOOK_URL
      ? bot.launch({ webhook: { domain: env.BOT_WEBHOOK_URL, port: env.PORT } })
      : bot.launch();

    const timeoutPromise = new Promise((_, reject) =>
      setTimeout(
        () => reject(new Error('bot.launch() did not resolve within 20s — check BOT_TOKEN and network egress to api.telegram.org')),
        20000
      )
    );

    await Promise.race([launchPromise, timeoutPromise]);
  };

  await launchWithTimeout();

  if (env.BOT_WEBHOOK_URL) {
    console.log(`[bot] launched via webhook at ${env.BOT_WEBHOOK_URL}`);
  } else {
    console.log('[bot] launched via long polling — bot is now live and listening for messages.');
  }

  scheduleJobs(bot);
  console.log('[app] StakeDX bot is fully up. Everything is managed via Telegram.');

  process.once('SIGINT', () => {
    logger.info('SIGINT received, shutting down...');
    bot.stop('SIGINT');
    process.exit(0);
  });
  process.once('SIGTERM', () => {
    logger.info('SIGTERM received, shutting down...');
    bot.stop('SIGTERM');
    process.exit(0);
  });
}

main().catch((err) => {
  console.error('[fatal] main() failed:', err);
  logger.error(`[fatal] ${err.stack || err.message}`);
  process.exit(1);
});
