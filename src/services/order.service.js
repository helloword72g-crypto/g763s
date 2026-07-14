const prisma = require('../config/db');
const env = require('../config/env');
const { generateOrderNumber } = require('../bot/utils/order.utils');
const { calculateOrder } = require('./rate.service');
const { logAction } = require('./audit.service');

const WALLETS = {
  TRC20: env.WALLET_TRC20,
  ERC20: env.WALLET_ERC20,
};

// Legal status transitions — prevents admins/bots from putting an order
// into an invalid state (e.g. COMPLETED -> PENDING).
const ALLOWED_TRANSITIONS = {
  PENDING: ['AWAITING_CONFIRMATION', 'CANCELLED'],
  AWAITING_CONFIRMATION: ['PAYMENT_RECEIVED', 'VERIFICATION', 'HOLD', 'REJECTED', 'CANCELLED'],
  PAYMENT_RECEIVED: ['VERIFICATION', 'HOLD', 'REJECTED'],
  VERIFICATION: ['PROCESSING', 'HOLD', 'REJECTED'],
  PROCESSING: ['COMPLETED', 'HOLD', 'REJECTED'],
  HOLD: ['VERIFICATION', 'PROCESSING', 'REJECTED', 'CANCELLED'],
  COMPLETED: [],
  REJECTED: [],
  CANCELLED: [],
};

async function createOrder({ userId, amountUsdt, network }) {
  if (amountUsdt < env.MIN_USDT) {
    throw new Error(`Minimum order amount is ${env.MIN_USDT} USDT.`);
  }
  if (env.MAX_USDT > 0 && amountUsdt > env.MAX_USDT) {
    throw new Error(`Maximum order amount is ${env.MAX_USDT} USDT.`);
  }

  const { rate, amountInr, networkFee } = await calculateOrder({ amountUsdt });
  const orderNumber = await generateOrderNumber();

  const order = await prisma.order.create({
    data: {
      orderNumber,
      userId,
      amountUsdt,
      network,
      rateApplied: rate,
      networkFee,
      amountInr,
      companyWallet: WALLETS[network],
      status: 'PENDING',
    },
  });

  await logAction({ actorType: 'USER', userId, action: 'ORDER_CREATED', meta: { orderNumber } });
  return order;
}

async function attachTxidAndPayout({ orderId, txid, payoutDetailId }) {
  const order = await prisma.order.findUnique({ where: { id: orderId } });
  if (!order) throw new Error('Order not found.');
  if (order.status !== 'PENDING') {
    throw new Error('This order has already been submitted.');
  }

  const updated = await prisma.order.update({
    where: { id: orderId },
    data: {
      txid,
      payoutDetailId,
      status: 'AWAITING_CONFIRMATION',
    },
  });

  await logAction({
    actorType: 'USER',
    userId: order.userId,
    action: 'ORDER_TXID_SUBMITTED',
    meta: { orderNumber: order.orderNumber, txid },
  });

  return updated;
}

async function transitionStatus({ orderId, newStatus, adminTelegramId, adminNote }) {
  const order = await prisma.order.findUnique({ where: { id: orderId } });
  if (!order) throw new Error('Order not found.');

  const allowed = ALLOWED_TRANSITIONS[order.status] || [];
  if (!allowed.includes(newStatus)) {
    throw new Error(`Cannot move order from ${order.status} to ${newStatus}.`);
  }

  const updated = await prisma.order.update({
    where: { id: orderId },
    data: {
      status: newStatus,
      adminNote: adminNote ?? order.adminNote,
      handledByTelegramId: adminTelegramId ? BigInt(adminTelegramId) : order.handledByTelegramId,
    },
  });

  await logAction({
    actorType: adminTelegramId ? 'ADMIN' : 'SYSTEM',
    adminTelegramId,
    userId: order.userId,
    action: 'ORDER_STATUS_CHANGED',
    meta: { orderNumber: order.orderNumber, from: order.status, to: newStatus, adminNote },
  });

  return updated;
}

async function getOrderByNumber(orderNumber) {
  return prisma.order.findUnique({
    where: { orderNumber },
    include: { user: true, payoutDetail: true },
  });
}

async function getUserOrders(userId, limit = 10) {
  return prisma.order.findMany({
    where: { userId },
    orderBy: { createdAt: 'desc' },
    take: limit,
  });
}

// Orders that need admin attention (excludes terminal + still-pending-on-user-side states)
async function getActionableOrders(limit = 15) {
  return prisma.order.findMany({
    where: {
      status: { in: ['AWAITING_CONFIRMATION', 'PAYMENT_RECEIVED', 'VERIFICATION', 'PROCESSING', 'HOLD'] },
    },
    include: { user: true },
    orderBy: { createdAt: 'asc' },
    take: limit,
  });
}

async function searchOrders(query, limit = 10) {
  return prisma.order.findMany({
    where: {
      OR: [
        { orderNumber: { contains: query, mode: 'insensitive' } },
        { txid: { contains: query, mode: 'insensitive' } },
      ],
    },
    include: { user: true },
    orderBy: { createdAt: 'desc' },
    take: limit,
  });
}

async function getOrderById(orderId) {
  return prisma.order.findUnique({
    where: { id: orderId },
    include: { user: true, payoutDetail: true },
  });
}

module.exports = {
  createOrder,
  attachTxidAndPayout,
  transitionStatus,
  getOrderByNumber,
  getUserOrders,
  getActionableOrders,
  searchOrders,
  getOrderById,
  ALLOWED_TRANSITIONS,
};
