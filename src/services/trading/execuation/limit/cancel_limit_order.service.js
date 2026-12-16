
const {
  TradingAccount,
  TradingOrder,
  TradingTransaction,
} = require("../../../../models/trading");

const limitOrderExecution = require(
  "./limit_order_execution.service"
);

const sequelize = require("../../../../config/db");



const {
  round,
  calculateNotional,
  calculateMargin,
} = require("../../calculations/trading_calculation.service");

const cancelLimitOrder = async ({ accountId, tradeId }) => {
  const transaction = await sequelize.transaction();

  try {
    accountId = String(accountId || "").trim();
    tradeId = String(tradeId || "").trim();

    if (!accountId || !tradeId) {
      throw new Error("Account ID and trade ID are required");
    }

    // Lock the order so execution and cancellation cannot
    // successfully process the same pending order.
    const order = await TradingOrder.findOne({
      where: {
        accountId,
        tradeId,
        orderType: "LIMIT",
      },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });

    if (!order) {
      throw new Error("Limit order not found");
    }

   if (!["OPEN", "PARTIALLY_FILLED"].includes(order.status)) {
  throw new Error(
    `Cannot cancel order with status ${order.status}`
  );
}

    const account = await TradingAccount.findOne({
      where: { accountId },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });

    if (!account) {
      throw new Error("Trading account not found");
    }

  const originalQuantity = Number(order.quantity);
const filledQuantity = Number(order.filledQuantity || 0);

const remainingQuantity = Number(
  (originalQuantity - filledQuantity).toFixed(8)
);

const price = Number(order.price);
const leverage = Number(order.leverage);

if (
  !Number.isFinite(originalQuantity) ||
  originalQuantity <= 0 ||
  !Number.isFinite(filledQuantity) ||
  filledQuantity < 0 ||
  filledQuantity > originalQuantity + 0.00000001 ||
  !Number.isFinite(remainingQuantity) ||
  remainingQuantity <= 0 ||
  !Number.isFinite(price) ||
  price <= 0 ||
  !Number.isFinite(leverage) ||
  leverage <= 0
) {
  throw new Error(
    "Invalid remaining order quantity or margin values"
  );
}

const marginTransaction = await TradingTransaction.findOne({
  where: {
    accountId,
    type: "MARGIN",
    referenceType: "ORDER",
    referenceId: order.id,
  },
  transaction,
  lock: transaction.LOCK.UPDATE,
});

if (!marginTransaction) {
  throw new Error("Order margin reservation transaction not found");
}

const recordedMargin = Number(marginTransaction.amount);

if (
  !Number.isFinite(recordedMargin) ||
  recordedMargin > 0.00000001
) {
  throw new Error("Invalid order margin reservation");
}

const reservedMargin = Math.abs(recordedMargin);



console.log("🔍 CANCEL MARGIN DEBUG", {
  orderId: order.id,
  originalQuantity,
  filledQuantity,
  remainingQuantity,
  price,
  leverage,
  recordedMargin,
  calculatedReservedMargin: reservedMargin,
  difference: Number(
    (Math.abs(recordedMargin) - reservedMargin).toFixed(8)
  ),
});

if (
  !Number.isFinite(recordedMargin) ||
  Math.abs(recordedMargin + reservedMargin) > 0.00000001
) {
  throw new Error("Order margin reservation mismatch");
}

   const oldBalance = Number(account.balance);
const oldAvailableBalance = Number(account.availableBalance);
const oldUsedMargin = Number(account.usedMargin);

if (
  !Number.isFinite(oldBalance) ||
  !Number.isFinite(oldAvailableBalance) ||
  !Number.isFinite(oldUsedMargin) ||
  oldUsedMargin < 0
) {
  throw new Error("Invalid trading account balance or margin values");
}

if (
  oldUsedMargin + 0.00000001 < reservedMargin
) {
  throw new Error("Account used margin does not match reservation");
}

const newUsedMargin = round(oldUsedMargin - reservedMargin);
  
    // Mark as cancelled inside the same transaction.
   let savedData = null;

if (order.idempotencyResponse) {
  savedData =
    typeof order.idempotencyResponse === "string"
      ? JSON.parse(order.idempotencyResponse)
      : order.idempotencyResponse;

  if (savedData?.response?.order) {
    savedData.response.order.status = "CANCELLED";
    savedData.response.order.filledQuantity = filledQuantity;
    savedData.response.order.remainingQuantity = remainingQuantity;
  }
}

await order.update(
  {
    status: "CANCELLED",
    ...(savedData
      ? {
          idempotencyResponse: JSON.stringify(savedData),
        }
      : {}),
  },
  { transaction }
);

    await account.update(
      {
        availableBalance: round(
          // oldAvailableBalance + amountToRelease
         oldAvailableBalance + reservedMargin
        ),
       usedMargin: newUsedMargin,
      },
      { transaction }
    );

    await marginTransaction.update(
  {
    amount: 0,
    description: `Margin reservation released for cancelled LIMIT order ${order.symbol}`,
  },
  { transaction }
);

    // await TradingTransaction.create(
    //   {
    //     accountId,
    //     type: "MARGIN_RELEASE",
    //     amount: round(amountToRelease),
    //     balanceBefore: round(oldBalance),
    //     balanceAfter: round(oldBalance),
    //     referenceType: "ORDER",
    //     referenceId: order.id,
    //     description: `Reserved margin and fee released for cancelled LIMIT order ${order.symbol}`,
    //   },
    //   { transaction }
    // );
await TradingTransaction.create(
  {
    accountId,
    type: "MARGIN_RELEASE",
    amount: round(reservedMargin),
    balanceBefore: round(oldBalance),
    balanceAfter: round(oldBalance),
    referenceType: "ORDER",
    referenceId: order.id,
    description: `Reserved margin released for cancelled LIMIT order ${order.symbol}`,
  },
  { transaction }
);
    await transaction.commit();

 try {
  await limitOrderExecution.syncLimitOrderSymbol(order.symbol);
} catch (syncError) {
  console.error(
    `❌ LIMIT ORDER SUBSCRIPTION SYNC FAILED | symbol=${order.symbol}`,
    syncError.message
  );
}

    return {
      success: true,
      message: "Limit order cancelled successfully",
      order: {
        id: order.id,
        tradeId: order.tradeId,
        symbol: order.symbol,
        status: "CANCELLED",
      },
      // released: {
      //   margin: round(reservedMargin),
      //   fee: round(reservedFee),
      //   total: round(amountToRelease),
      // },
released: {
  margin: round(reservedMargin),
  fee: 0,
  total: round(reservedMargin),
},
    };
  } catch (error) {
    if (!transaction.finished) {
      await transaction.rollback();
    }
    throw error;
  }
};

module.exports = { cancelLimitOrder };