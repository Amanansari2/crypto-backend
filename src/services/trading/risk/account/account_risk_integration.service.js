
const { Op } = require("sequelize");

const {
  TradingAccount,
  TradingOrder,
  TradingTransaction,
  TradingPosition,
} = require("../../../../models/trading");

const {
  buildReservedOrders,
} = require("../../calculations/account_calculation.service");

const {
  calculateAccountRiskSnapshot,
} = require("./account_risk.service");

// --------------------------------------------------
// Get account risk snapshot using database records
// --------------------------------------------------

const getAccountRiskSnapshot = async ({
  accountId,
  transaction = null,
}) => {
  accountId = String(accountId || "").trim();

  if (!accountId) {
    throw new Error("Account ID is required");
  }

  const queryOptions = transaction ? { transaction } : {};

  // 1. Trading account
  const account = await TradingAccount.findOne({
    where: {
      accountId,
      status: "ACTIVE",
    },
    ...queryOptions,
  });

  if (!account) {
    throw new Error("Active trading account not found");
  }

  // 2. Open positions
  const positions = await TradingPosition.findAll({
    where: {
      accountId,
      status: "OPEN",
    },
    ...queryOptions,
  });

  // 3. Active LIMIT orders
  const orders = await TradingOrder.findAll({
    where: {
      accountId,
      orderType: "LIMIT",
      status: {
        [Op.in]: ["OPEN", "PARTIALLY_FILLED"],
      },
    },
    ...queryOptions,
  });

  // 4. Corresponding MARGIN transactions
  const orderIds = orders.map((order) => order.id);

  const marginTransactions = orderIds.length
    ? await TradingTransaction.findAll({
        where: {
          accountId,
          type: "MARGIN",
          referenceType: "ORDER",
          referenceId: {
            [Op.in]: orderIds,
          },
        },
        ...queryOptions,
      })
    : [];

  // 5. Adapt modified LIMIT reservation descriptions
  // without changing anything in the database.
  const normalizedTransactions = marginTransactions.map(
    (item) => {
      const data = item.get({ plain: true });

      const prefix =
        "Margin reservation adjusted for modified LIMIT ";

      if (
        typeof data.description === "string" &&
        data.description.startsWith(prefix)
      ) {
        data.description =
          "LIMIT " +
          data.description.slice(prefix.length);
      }

      return data;
    }
  );

  // 6. Build reserved order data
  const reservedOrders = buildReservedOrders({
    orders,
    marginTransactions: normalizedTransactions,
  });

  // 7. Use stored mark prices for each open position
  const markPrices = {};

  for (const position of positions) {
    const symbol = String(position.symbol || "")
      .trim()
      .toUpperCase();

    if (!symbol) {
      throw new Error("Position symbol is missing");
    }

    markPrices[symbol] = position.markPrice;
  }

  // 8. Calculate account risk
  return calculateAccountRiskSnapshot({
    account: account.get({ plain: true }),
    positions: positions.map((item) =>
      item.get({ plain: true })
    ),
    reservedOrders,
    markPrices,
    transaction,
  });
};

module.exports = {
  getAccountRiskSnapshot,
};
