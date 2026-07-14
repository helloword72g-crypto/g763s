const prisma = require('../config/db');
const logger = require('../config/logger');

async function logAction({ actorType, userId = null, adminTelegramId = null, action, meta = {} }) {
  try {
    await prisma.auditLog.create({
      data: {
        actorType,
        userId,
        adminTelegramId: adminTelegramId ? BigInt(adminTelegramId) : null,
        action,
        meta,
      },
    });
  } catch (err) {
    // Audit logging must never crash the main flow — log and move on.
    logger.error(`[audit] failed to write log for action=${action}: ${err.message}`);
  }
}

module.exports = { logAction };
