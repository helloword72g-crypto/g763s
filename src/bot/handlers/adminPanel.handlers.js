const { Markup } = require('telegraf');
const prisma = require('../../config/db');
const { isTelegramAdmin } = require('./admin.handlers');
const {
  transitionStatus,
  getActionableOrders,
  searchOrders,
  getOrderById,
  getOrderByNumber,
  ALLOWED_TRANSITIONS,
} = require('../../services/order.service');
const { invalidateTierCache } = require('../../services/rate.service');
const { notifyOrderStatus } = require('../../services/notification.service');

const STATUS_EMOJI = {
  PENDING: '🟡',
  AWAITING_CONFIRMATION: '🟠',
  PAYMENT_RECEIVED: '🔵',
  VERIFICATION: '🔍',
  PROCESSING: '⚙️',
  COMPLETED: '✅',
  REJECTED: '❌',
  CANCELLED: '🚫',
  HOLD: '⏸️',
};

function guard(ctx) {
  if (!isTelegramAdmin(ctx)) {
    ctx.reply("⛔ You're not authorized to use admin commands.");
    return false;
  }
  return true;
}

// ---------------------------------------------------------------------
// /admin — main menu
// ---------------------------------------------------------------------
async function adminMenuHandler(ctx) {
  if (!guard(ctx)) return;
  await ctx.replyWithMarkdown(
    '🛠️ *StakeDX Admin Panel*',
    Markup.inlineKeyboard([
      [Markup.button.callback('📊 Stats', 'admin:stats'), Markup.button.callback('📦 Orders', 'admin:orders')],
      [Markup.button.callback('📈 Rates', 'admin:rates'), Markup.button.callback('🎁 Promo Codes', 'admin:promo')],
      [Markup.button.callback('📤 Export CSV', 'admin:export')],
    ])
  );
}

// ---------------------------------------------------------------------
// Stats
// ---------------------------------------------------------------------
async function statsHandler(ctx) {
  if (!guard(ctx)) return;
  await ctx.answerCbQuery?.();

  const startOfDay = new Date();
  startOfDay.setHours(0, 0, 0, 0);

  const [total, today, completed, pending, cancelled, agg] = await Promise.all([
    prisma.order.count(),
    prisma.order.count({ where: { createdAt: { gte: startOfDay } } }),
    prisma.order.count({ where: { status: 'COMPLETED' } }),
    prisma.order.count({
      where: { status: { in: ['PENDING', 'AWAITING_CONFIRMATION', 'VERIFICATION', 'PROCESSING'] } },
    }),
    prisma.order.count({ where: { status: 'CANCELLED' } }),
    prisma.order.aggregate({ where: { status: 'COMPLETED' }, _sum: { amountUsdt: true, amountInr: true } }),
  ]);

  const msg =
    `📊 *Dashboard*\n\n` +
    `Total Orders: ${total}\n` +
    `Today's Orders: ${today}\n` +
    `Completed: ${completed}\n` +
    `Pending: ${pending}\n` +
    `Cancelled: ${cancelled}\n\n` +
    `Total USDT Purchased: ${agg._sum.amountUsdt || 0}\n` +
    `Total INR Paid: ₹${agg._sum.amountInr || 0}`;

  if (ctx.callbackQuery) await ctx.editMessageText(msg, { parse_mode: 'Markdown' });
  else await ctx.replyWithMarkdown(msg);
}

// ---------------------------------------------------------------------
// Orders needing action — list + tap to open
// ---------------------------------------------------------------------
async function ordersListHandler(ctx) {
  if (!guard(ctx)) return;
  await ctx.answerCbQuery?.();

  const orders = await getActionableOrders(15);
  if (!orders.length) {
    const msg = '✅ No orders need attention right now.';
    if (ctx.callbackQuery) await ctx.editMessageText(msg);
    else await ctx.reply(msg);
    return;
  }

  const buttons = orders.map((o) => [
    Markup.button.callback(
      `${STATUS_EMOJI[o.status]} ${o.orderNumber} — ${o.amountUsdt} USDT (${o.status})`,
      `admin:order:${o.id}`
    ),
  ]);

  const msg = `📦 *Orders needing action* (${orders.length})\nTap one to view details:`;
  if (ctx.callbackQuery) {
    await ctx.editMessageText(msg, { parse_mode: 'Markdown', ...Markup.inlineKeyboard(buttons) });
  } else {
    await ctx.replyWithMarkdown(msg, Markup.inlineKeyboard(buttons));
  }
}

// /order <orderNumber or search text> — direct lookup from command
async function orderSearchCommand(ctx) {
  if (!guard(ctx)) return;
  const query = ctx.message.text.replace(/^\/order(?:s)?\s*/i, '').trim();
  if (!query) return ordersListHandler(ctx);

  const exact = await getOrderByNumber(query.toUpperCase());
  if (exact) return showOrderDetail(ctx, exact.id);

  const results = await searchOrders(query, 10);
  if (!results.length) {
    await ctx.reply('No matching orders found.');
    return;
  }
  const buttons = results.map((o) => [
    Markup.button.callback(`${STATUS_EMOJI[o.status]} ${o.orderNumber} (${o.status})`, `admin:order:${o.id}`),
  ]);
  await ctx.reply(`Found ${results.length} order(s):`, Markup.inlineKeyboard(buttons));
}

async function orderDetailCallback(ctx) {
  if (!guard(ctx)) return;
  const orderId = ctx.callbackQuery.data.split(':')[2];
  await ctx.answerCbQuery();
  await showOrderDetail(ctx, orderId, true);
}

async function showOrderDetail(ctx, orderId, edit = false) {
  const order = await getOrderById(orderId);
  if (!order) {
    await ctx.reply('Order not found.');
    return;
  }

  const payout = order.payoutDetail;
  const payoutLine = payout
    ? payout.method === 'UPI'
      ? `UPI: ${payout.upiId}`
      : `Bank: ${payout.accountName}, A/C ${payout.accountNumber}, IFSC ${payout.ifsc}`
    : 'Not submitted yet';

  const msg =
    `${STATUS_EMOJI[order.status]} *Order ${order.orderNumber}*\n\n` +
    `User: @${order.user.username || order.user.telegramId}\n` +
    `Amount: ${order.amountUsdt} USDT (${order.network})\n` +
    `Rate: ₹${order.rateApplied} | Fee: ₹${order.networkFee}\n` +
    `Payout: ₹${order.amountInr}\n` +
    `Status: *${order.status}*\n` +
    `TXID: ${order.txid ? `\`${order.txid}\`` : 'Not submitted'}\n` +
    `Payout Details: ${payoutLine}\n` +
    (order.adminNote ? `Note: ${order.adminNote}\n` : '');

  const nextStates = ALLOWED_TRANSITIONS[order.status] || [];
  const actionLabels = {
    PAYMENT_RECEIVED: '🔵 Mark USDT Received',
    VERIFICATION: '🔍 Start Verification',
    PROCESSING: '⚙️ Start Payout',
    COMPLETED: '✅ Mark Completed (Paid)',
    HOLD: '⏸️ Hold',
    REJECTED: '❌ Reject',
    CANCELLED: '🚫 Cancel',
    AWAITING_CONFIRMATION: '🟠 Reopen',
  };

  const buttons = nextStates.map((s) => [
    Markup.button.callback(actionLabels[s] || s, `admin:status:${order.id}:${s}`),
  ]);
  buttons.push([Markup.button.callback('⬅️ Back to list', 'admin:orders')]);

  const extra = { parse_mode: 'Markdown', ...Markup.inlineKeyboard(buttons) };
  if (edit) await ctx.editMessageText(msg, extra);
  else await ctx.replyWithMarkdown(msg, Markup.inlineKeyboard(buttons));
}

async function orderStatusChangeCallback(ctx) {
  if (!guard(ctx)) return;
  const [, , orderId, newStatus] = ctx.callbackQuery.data.split(':');
  await ctx.answerCbQuery(`Updating to ${newStatus}...`);

  try {
    const order = await transitionStatus({
      orderId,
      newStatus,
      adminTelegramId: ctx.from.id,
    });
    const user = await prisma.user.findUnique({ where: { id: order.userId } });
    await notifyOrderStatus(ctx.telegram, user.telegramId, order);
    await showOrderDetail(ctx, orderId, true);
  } catch (err) {
    await ctx.reply(`⚠️ ${err.message}`);
  }
}

// ---------------------------------------------------------------------
// Rates: /rates to list, /setrate <min> <max|0> <rate> to add/update
// ---------------------------------------------------------------------
async function ratesListHandler(ctx) {
  if (!guard(ctx)) return;
  await ctx.answerCbQuery?.();

  const tiers = await prisma.rateTier.findMany({ orderBy: { minAmount: 'asc' } });
  if (!tiers.length) {
    const msg = 'No rate tiers configured yet. Use /setrate <min> <max|0> <rate>';
    if (ctx.callbackQuery) await ctx.editMessageText(msg);
    else await ctx.reply(msg);
    return;
  }

  const lines = tiers.map(
    (t) => `${t.isActive ? '🟢' : '⚪'} ${t.minAmount} - ${t.maxAmount ?? '∞'} USDT → ₹${t.rate}/USDT`
  );
  const msg =
    `📈 *Rate Tiers*\n\n${lines.join('\n')}\n\n` +
    `Update: \`/setrate <min> <max|0> <rate>\`\n(use 0 for max to mean unlimited)`;

  if (ctx.callbackQuery) await ctx.editMessageText(msg, { parse_mode: 'Markdown' });
  else await ctx.replyWithMarkdown(msg);
}

async function setRateCommand(ctx) {
  if (!guard(ctx)) return;
  const parts = ctx.message.text.trim().split(/\s+/).slice(1);
  if (parts.length !== 3) {
    await ctx.reply('Usage: /setrate <min> <max|0 for unlimited> <rate>\nExample: /setrate 100 499 93.5');
    return;
  }
  const [minStr, maxStr, rateStr] = parts;
  const minAmount = parseFloat(minStr);
  const maxAmount = parseFloat(maxStr);
  const rate = parseFloat(rateStr);

  if ([minAmount, maxAmount, rate].some((n) => isNaN(n))) {
    await ctx.reply('⚠️ All values must be numbers.');
    return;
  }

  const existing = await prisma.rateTier.findFirst({ where: { minAmount } });
  if (existing) {
    await prisma.rateTier.update({
      where: { id: existing.id },
      data: { maxAmount: maxAmount === 0 ? null : maxAmount, rate },
    });
  } else {
    await prisma.rateTier.create({
      data: { minAmount, maxAmount: maxAmount === 0 ? null : maxAmount, rate },
    });
  }
  await invalidateTierCache();
  await ctx.reply(`✅ Rate tier saved: ${minAmount} - ${maxAmount || '∞'} USDT → ₹${rate}/USDT`);
}

// ---------------------------------------------------------------------
// Promo codes: /promo <code> <bonus%> [maxUses] [expiryDays], /promolist
// ---------------------------------------------------------------------
async function promoListHandler(ctx) {
  if (!guard(ctx)) return;
  await ctx.answerCbQuery?.();

  const promos = await prisma.promoCode.findMany({ orderBy: { createdAt: 'desc' }, take: 15 });
  if (!promos.length) {
    const msg = 'No promo codes yet. Use /promo <code> <bonus%> [maxUses] [expiryDays]';
    if (ctx.callbackQuery) await ctx.editMessageText(msg);
    else await ctx.reply(msg);
    return;
  }

  const lines = promos.map(
    (p) =>
      `${p.isActive ? '🟢' : '⚪'} \`${p.code}\` +${p.bonusPercent}% — used ${p.usedCount}${
        p.maxUses ? `/${p.maxUses}` : ''
      }${p.expiresAt ? ` — expires ${p.expiresAt.toISOString().slice(0, 10)}` : ''}`
  );
  const msg = `🎁 *Promo Codes*\n\n${lines.join('\n')}`;

  if (ctx.callbackQuery) await ctx.editMessageText(msg, { parse_mode: 'Markdown' });
  else await ctx.replyWithMarkdown(msg);
}

async function createPromoCommand(ctx) {
  if (!guard(ctx)) return;
  const parts = ctx.message.text.trim().split(/\s+/).slice(1);
  if (parts.length < 2) {
    await ctx.reply('Usage: /promo <code> <bonus%> [maxUses] [expiryDays]\nExample: /promo WELCOME10 1.5 100 30');
    return;
  }
  const [code, bonusStr, maxUsesStr, expiryDaysStr] = parts;
  const bonusPercent = parseFloat(bonusStr);
  if (isNaN(bonusPercent)) {
    await ctx.reply('⚠️ bonus% must be a number.');
    return;
  }
  const maxUses = maxUsesStr ? parseInt(maxUsesStr, 10) : null;
  const expiresAt = expiryDaysStr
    ? new Date(Date.now() + parseInt(expiryDaysStr, 10) * 24 * 60 * 60 * 1000)
    : null;

  try {
    await prisma.promoCode.create({
      data: { code: code.toUpperCase(), bonusPercent, maxUses, expiresAt },
    });
    await ctx.reply(`✅ Promo code \`${code.toUpperCase()}\` created (+${bonusPercent}%).`, {
      parse_mode: 'Markdown',
    });
  } catch (err) {
    await ctx.reply(`⚠️ ${err.code === 'P2002' ? 'That code already exists.' : err.message}`);
  }
}

// ---------------------------------------------------------------------
// CSV Export — sent as a Telegram document
// ---------------------------------------------------------------------
async function exportCsvHandler(ctx) {
  if (!guard(ctx)) return;
  await ctx.answerCbQuery?.('Generating export...');

  const orders = await prisma.order.findMany({
    include: { user: true },
    orderBy: { createdAt: 'desc' },
    take: 5000,
  });

  const header = 'OrderNumber,TelegramUsername,AmountUSDT,Network,RateApplied,AmountINR,Status,TXID,CreatedAt\n';
  const rows = orders
    .map((o) =>
      [
        o.orderNumber,
        o.user.username || o.user.telegramId.toString(),
        o.amountUsdt,
        o.network,
        o.rateApplied,
        o.amountInr,
        o.status,
        o.txid || '',
        o.createdAt.toISOString(),
      ].join(',')
    )
    .join('\n');

  const buffer = Buffer.from(header + rows, 'utf-8');
  await ctx.replyWithDocument({ source: buffer, filename: `stakedx_orders_${Date.now()}.csv` });
}

module.exports = {
  adminMenuHandler,
  statsHandler,
  ordersListHandler,
  orderSearchCommand,
  orderDetailCallback,
  orderStatusChangeCallback,
  ratesListHandler,
  setRateCommand,
  promoListHandler,
  createPromoCommand,
  exportCsvHandler,
};
