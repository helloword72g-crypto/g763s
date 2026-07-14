const prisma = require('./config/db');

/**
 * Ensures default rate tiers exist so the bot works out of the box with
 * zero manual setup. Runs automatically on every startup — if tiers
 * already exist (real deployment with custom rates), this does nothing.
 * No CLI, no separate "seed" step required.
 */
async function ensureDefaultData() {
  const existingCount = await prisma.rateTier.count();

  if (existingCount === 0) {
    console.log('[bootstrap] No rate tiers found — creating defaults...');
    const tiers = [
      { minAmount: 10, maxAmount: 49, rate: 92.5 },
      { minAmount: 50, maxAmount: 99, rate: 93.0 },
      { minAmount: 100, maxAmount: 499, rate: 93.5 },
      { minAmount: 500, maxAmount: 999, rate: 94.0 },
      { minAmount: 1000, maxAmount: null, rate: 94.5 },
    ];
    for (const tier of tiers) {
      await prisma.rateTier.create({ data: tier });
    }
    console.log('[bootstrap] Default rate tiers created. Adjust anytime with /setrate in the bot.');
  } else {
    console.log(`[bootstrap] ${existingCount} rate tier(s) already exist — skipping defaults.`);
  }

  const upiSetting = await prisma.setting.findUnique({ where: { key: 'UPI_ENABLED' } });
  if (!upiSetting) {
    await prisma.setting.create({ data: { key: 'UPI_ENABLED', value: 'true' } });
  }
  const impsSetting = await prisma.setting.findUnique({ where: { key: 'IMPS_ENABLED' } });
  if (!impsSetting) {
    await prisma.setting.create({ data: { key: 'IMPS_ENABLED', value: 'true' } });
  }
}

module.exports = { ensureDefaultData };
