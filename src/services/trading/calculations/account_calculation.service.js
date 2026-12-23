
const {
  toNumber,
  round,
} = require("./trading_calculation.service");

// --------------------------------------------------
// Helpers
// --------------------------------------------------

const readAmount = (value, fieldName, allowNegative = false) => {
  const amount = toNumber(value ?? 0);

  if (
    !Number.isFinite(amount) ||
    (!allowNegative && amount < 0)
  ) {
    throw new Error(`Invalid financial value: ${fieldName}`);
  }

  return amount;
};

const normalizeMarginMode = (mode) => {
  const normalized = String(mode || "ISOLATED")
    .trim()
    .toUpperCase();

  if (!["CROSS", "ISOLATED"].includes(normalized)) {
    throw new Error(`Invalid margin mode: ${mode}`);
  }

  return normalized;
};

const sum = (items, selector) =>
  items.reduce((total, item) => total + selector(item), 0);

// --------------------------------------------------
// Calculate Account Snapshot
// --------------------------------------------------

const calculateAccountSnapshot = ({
  account,
  positions = [],
  reservedOrders = [],
}) => {
  if (!account) {
    throw new Error("Trading account is required");
  }

  if (!Array.isArray(positions) || !Array.isArray(reservedOrders)) {
    throw new Error("Invalid account calculation inputs");
  }

  const balance = readAmount(account.balance, "balance");

  const realizedPnl = readAmount(
    account.realizedPnl,
    "realizedPnl",
    true
  );

  const totalFees = readAmount(
    account.totalFees,
    "totalFees"
  );

  const openPositions = positions.filter(
    (position) => position.status === "OPEN"
  );

  const activeReservedOrders = reservedOrders.filter(
    (order) =>
      ["OPEN", "PARTIALLY_FILLED"].includes(order.status)
  );

  const normalizedPositions = openPositions.map((position) => ({
    marginMode: normalizeMarginMode(position.marginMode),
    margin: readAmount(position.margin, "position.margin"),
    unrealizedPnl: readAmount(
      position.unrealizedPnl,
      "position.unrealizedPnl",
      true
    ),
  }));

  const normalizedOrders = activeReservedOrders.map((order) => ({
    marginMode: normalizeMarginMode(order.marginMode),
    reservedMargin: readAmount(
      order.reservedMargin,
      "order.reservedMargin"
    ),
  }));

  // --------------------------------------------------
  // Position margin
  // --------------------------------------------------

  const crossPositionMargin = sum(
    normalizedPositions.filter((p) => p.marginMode === "CROSS"),
    (p) => p.margin
  );

  const isolatedPositionMargin = sum(
    normalizedPositions.filter((p) => p.marginMode === "ISOLATED"),
    (p) => p.margin
  );

  // --------------------------------------------------
  // Reserved order margin
  // --------------------------------------------------

  const crossReservedMargin = sum(
    normalizedOrders.filter((o) => o.marginMode === "CROSS"),
    (o) => o.reservedMargin
  );

  const isolatedReservedMargin = sum(
    normalizedOrders.filter((o) => o.marginMode === "ISOLATED"),
    (o) => o.reservedMargin
  );

  // --------------------------------------------------
  // Unrealized PnL
  // --------------------------------------------------

  const crossUnrealizedPnl = sum(
    normalizedPositions.filter((p) => p.marginMode === "CROSS"),
    (p) => p.unrealizedPnl
  );

  const isolatedUnrealizedPnl = sum(
    normalizedPositions.filter((p) => p.marginMode === "ISOLATED"),
    (p) => p.unrealizedPnl
  );

  const totalUnrealizedPnl =
    crossUnrealizedPnl + isolatedUnrealizedPnl;

  // --------------------------------------------------
  // Equity
  // --------------------------------------------------

  const equity = balance + totalUnrealizedPnl;

  // --------------------------------------------------
  // Cross margin pool
  // Isolated collateral remains separate.
  // --------------------------------------------------

  const isolatedLockedMargin =
    isolatedPositionMargin + isolatedReservedMargin;

  const crossPoolEquity =
    balance - isolatedLockedMargin + crossUnrealizedPnl;

  const crossUsedMargin =
    crossPositionMargin + crossReservedMargin;

  const availableBalance =
    crossPoolEquity - crossUsedMargin;

  // --------------------------------------------------
  // Total margin
  // --------------------------------------------------

  const totalUsedMargin =
    crossPositionMargin +
    isolatedPositionMargin +
    crossReservedMargin +
    isolatedReservedMargin;

  return {
    balance: round(balance),
    realizedPnl: round(realizedPnl),
    unrealizedPnl: round(totalUnrealizedPnl),
    crossUnrealizedPnl: round(crossUnrealizedPnl),
    isolatedUnrealizedPnl: round(isolatedUnrealizedPnl),

    equity: round(equity),

    crossPoolEquity: round(crossPoolEquity),
    availableBalance: round(availableBalance),

    crossPositionMargin: round(crossPositionMargin),
    isolatedPositionMargin: round(isolatedPositionMargin),

    crossReservedMargin: round(crossReservedMargin),
    isolatedReservedMargin: round(isolatedReservedMargin),

    crossUsedMargin: round(crossUsedMargin),
    totalUsedMargin: round(totalUsedMargin),

    totalFees: round(totalFees),
  };
};

const isLimitReservation = (transaction) => {
  const description = String(transaction.description || "");

  return (
    description.startsWith("Margin reserved for LIMIT ") ||
    description.startsWith("No margin reserved for reduce-only LIMIT ") ||
    description.startsWith("LIMIT ")
  );
};

const buildReservedOrders = ({
  orders = [],
  marginTransactions = [],
}) => {
  if (!Array.isArray(orders) || !Array.isArray(marginTransactions)) {
    throw new Error("Invalid reserved order inputs");
  }

  return orders
    .filter((order) =>
      order.orderType === "LIMIT" &&
      ["OPEN", "PARTIALLY_FILLED"].includes(order.status)
    )
    .map((order) => {
      const orderId = String(order.id);

      const reservations = marginTransactions.filter((transaction) =>
        transaction.type === "MARGIN" &&
        transaction.referenceType === "ORDER" &&
        String(transaction.referenceId) === orderId &&
        isLimitReservation(transaction)
      );

      if (reservations.length !== 1) {
        throw new Error(
          `Expected one margin reservation for LIMIT order ${orderId}, found ${reservations.length}`
        );
      }

      const amount = toNumber(reservations[0].amount);

      if (!Number.isFinite(amount) || amount > 0) {
        throw new Error(`Invalid reserved margin for order ${orderId}`);
      }

      return {
        marginMode: normalizeMarginMode(order.marginMode),
        reservedMargin: Math.abs(amount),
        status: order.status,
      };
    });
};

module.exports = {
  calculateAccountSnapshot,
  buildReservedOrders,
};
