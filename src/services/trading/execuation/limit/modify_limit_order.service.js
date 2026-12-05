const {
  TradingAccount,
  TradingOrder,
  TradingTransaction,
} = require("../../../../models/trading");


const BinancePair = require(
  "../../../../models/binance/binance_pair_model"
);



const sequelize = require("../../../../config/db");


const {
  round,
  calculateNotional,
  calculateMargin,
} = require("../../calculations/trading_calculation.service");




const modifyLimitOrder = async ({
  accountId,
  tradeId,
  price,
  quantity,
  takeProfit,
  stopLoss,
}) => {
  const transaction = await sequelize.transaction();

  try {
    accountId = String(accountId || "").trim();
    tradeId = String(tradeId || "").trim();
    price = Number(price);
    quantity = Number(quantity);

    if (!accountId || !tradeId) {
      throw new Error("Account ID and trade ID are required");
    }

    if (!Number.isFinite(price) || price <= 0) {
      throw new Error("Limit price must be greater than 0");
    }

    if (!Number.isFinite(quantity) || quantity <= 0) {
      throw new Error("Quantity must be greater than 0");
    }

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
    `Cannot modify order with status ${order.status}`
  );
}
    const account = await TradingAccount.findOne({
  where: {
    accountId,
    status: "ACTIVE",
  },
  transaction,
  lock: transaction.LOCK.UPDATE,
});

    if (!account) {
      throw new Error("Trading account not found");
    }

    const pair = await BinancePair.findOne({
      where: { symbol: order.symbol },
      transaction,
    });

    if (!pair) {
      throw new Error(
        `${order.symbol} is not an active Futures pair`
      );
    }

    const symbol = String(order.symbol).toUpperCase();

 


    // Preserve existing TP/SL when fields are omitted.
// Explicit null clears the corresponding value.
let effectiveTakeProfit =
  takeProfit === undefined
    ? order.takeProfit
    : takeProfit;

let effectiveStopLoss =
  stopLoss === undefined
    ? order.stopLoss
    : stopLoss;

if (effectiveTakeProfit !== null && effectiveTakeProfit !== undefined) {
  effectiveTakeProfit = Number(effectiveTakeProfit);

  if (
    !Number.isFinite(effectiveTakeProfit) ||
    effectiveTakeProfit <= 0
  ) {
    throw new Error("Invalid take profit price");
  }
} else {
  effectiveTakeProfit = null;
}

if (effectiveStopLoss !== null && effectiveStopLoss !== undefined) {
  effectiveStopLoss = Number(effectiveStopLoss);

  if (
    !Number.isFinite(effectiveStopLoss) ||
    effectiveStopLoss <= 0
  ) {
    throw new Error("Invalid stop loss price");
  }
} else {
  effectiveStopLoss = null;
}

// Match existing LIMIT order placement rules.
if (order.side === "BUY") {
  if (
    effectiveTakeProfit !== null &&
    effectiveTakeProfit <= price
  ) {
    throw new Error("BUY take profit must be above limit price");
  }

  if (
    effectiveStopLoss !== null &&
    effectiveStopLoss >= price
  ) {
    throw new Error("BUY stop loss must be below limit price");
  }
} else if (order.side === "SELL") {
  if (
    effectiveTakeProfit !== null &&
    effectiveTakeProfit >= price
  ) {
    throw new Error("SELL take profit must be below limit price");
  }

  if (
    effectiveStopLoss !== null &&
    effectiveStopLoss <= price
  ) {
    throw new Error("SELL stop loss must be above limit price");
  }
} else {
  throw new Error("Invalid limit order side");
}

   const leverage = Number(order.leverage);
const oldQuantity = Number(order.quantity);
const oldPrice = Number(order.price);
const filledQuantity = Number(order.filledQuantity || 0);

if (
  !Number.isFinite(leverage) ||
  leverage < 1 ||
  !Number.isFinite(oldQuantity) ||
  oldQuantity <= 0 ||
  !Number.isFinite(oldPrice) ||
  oldPrice <= 0 ||
  !Number.isFinite(filledQuantity) ||
  filledQuantity < 0 ||
  filledQuantity >= oldQuantity ||
  quantity <= filledQuantity
) {
  throw new Error("Invalid LIMIT order modification values");
}

const oldRemainingQuantity = Number(
  (oldQuantity - filledQuantity).toFixed(8)
);

const newRemainingQuantity = Number(
  (quantity - filledQuantity).toFixed(8)
);

if (
  !Number.isFinite(oldRemainingQuantity) ||
  oldRemainingQuantity <= 0 ||
  !Number.isFinite(newRemainingQuantity) ||
  newRemainingQuantity <= 0
) {
  throw new Error("Invalid remaining order quantity");
}

const isReduceOnly = Boolean(order.reduceOnly);

const oldMargin = isReduceOnly
  ? 0
  : calculateMargin(
      calculateNotional(oldRemainingQuantity, oldPrice),
      leverage
    );

const newMargin = isReduceOnly
  ? 0
  : calculateMargin(
      calculateNotional(newRemainingQuantity, price),
      leverage
    );

if (
  !Number.isFinite(oldMargin) ||
  oldMargin < 0 ||
  !Number.isFinite(newMargin) ||
  newMargin < 0
) {
  throw new Error("Invalid order margin calculation");
}

const marginDifference = round(newMargin - oldMargin);

const availableBalance = Number(account.availableBalance);
const usedMargin = Number(account.usedMargin);

if (
  !Number.isFinite(availableBalance) ||
  !Number.isFinite(usedMargin) ||
  usedMargin < 0
) {
  throw new Error("Invalid trading account margin values");
}

if (
  marginDifference > 0 &&
  marginDifference > availableBalance
) {
  throw new Error("Insufficient available balance");
}

const newAvailableBalance = round(
  availableBalance - marginDifference
);

const newUsedMargin = round(
  usedMargin + marginDifference
);

if (newUsedMargin < 0) {
  throw new Error("Invalid used margin adjustment");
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
  throw new Error(
    "Order margin reservation transaction not found"
  );
}

const previousMarginAmount = Number(marginTransaction.amount);

if (!Number.isFinite(previousMarginAmount)) {
  throw new Error("Invalid existing margin reservation");
}

if (
  Math.abs(previousMarginAmount + oldMargin) > 0.00000001
) {
  throw new Error(
    `Order margin reservation mismatch | DB=${previousMarginAmount} Expected=${-oldMargin}`
  );
}

await account.update(
  {
    availableBalance: newAvailableBalance,
    usedMargin: newUsedMargin,
  },
  { transaction }
);

await marginTransaction.update(
  {
    amount: round(-newMargin),
    description:
      `Margin reservation adjusted for modified LIMIT ${order.side} ${quantity} ${symbol}`,
  },
  { transaction }
);
  

  await order.update(
  {
    price: round(price),
    quantity: round(quantity),
    takeProfit:
      effectiveTakeProfit === null
        ? null
        : round(effectiveTakeProfit),
    stopLoss:
      effectiveStopLoss === null
        ? null
        : round(effectiveStopLoss),
  },
  { transaction }
);

   
await transaction.commit();

// Trigger limit-order execution after the modification is committed.
try {
  const {
    checkOpenLimitOrders,
  } = require("./limit_order_execution.service");

  await checkOpenLimitOrders(symbol);
} catch (executionError) {
  console.error(
    `[LIMIT MODIFY] Immediate execution check failed for ${symbol}:`,
    executionError
  );
}

// Fetch the latest order state because execution may have filled it.
const updatedOrder = await TradingOrder.findOne({
  where: {
    id: order.id,
    accountId,
  },
});

return {
  success: true,
  message: "Limit order modified successfully",
  order: {
    id: updatedOrder.id,
    tradeId: updatedOrder.tradeId,
    accountId: updatedOrder.accountId,
    symbol: updatedOrder.symbol,
    side: updatedOrder.side,
    price: Number(updatedOrder.price),
    quantity: Number(updatedOrder.quantity),
    filledQuantity: Number(updatedOrder.filledQuantity || 0),
    averagePrice: updatedOrder.averagePrice
      ? Number(updatedOrder.averagePrice)
      : null,
    takeProfit: updatedOrder.takeProfit,
    stopLoss: updatedOrder.stopLoss,
    status: updatedOrder.status,
  },
  reservation: {
    newMargin: round(newMargin),
    availableBalanceAdjustment: round(-marginDifference),
  },
};

  } catch (error) {
    if (!transaction.finished) {
      await transaction.rollback();
    }

    throw error;
  }
};

module.exports = { modifyLimitOrder };
