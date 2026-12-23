const {
  TradingAccount,
  TradingOrder,
  TradingTransaction,
   TradingPosition,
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
 

 const accountMarginMode = String(
  account.marginMode || "ISOLATED"
).trim().toUpperCase();

const orderMarginMode = String(
  order.marginMode || ""
).trim().toUpperCase();

if (!["CROSS", "ISOLATED"].includes(accountMarginMode)) {
  throw new Error("Invalid account margin mode");
}

if (orderMarginMode !== accountMarginMode) {
  throw new Error(
    `LIMIT order margin mode does not match account margin mode: ${accountMarginMode}`
  );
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

// Match LIMIT order placement rules for ONE_WAY and HEDGE.

const positionMode = String(
  account.positionMode || ""
).trim().toUpperCase();

if (!["ONE_WAY", "HEDGE"].includes(positionMode)) {
  throw new Error("Invalid account position mode");
}

const targetPositionSide =
  positionMode === "HEDGE"
    ? String(order.positionSide || "").toUpperCase()
    : order.side === "BUY"
      ? "LONG"
      : order.side === "SELL"
        ? "SHORT"
        : null;

if (!["LONG", "SHORT"].includes(targetPositionSide)) {
  throw new Error("Invalid order position side");
}

if (targetPositionSide === "LONG") {
  if (
    effectiveTakeProfit !== null &&
    effectiveTakeProfit <= price
  ) {
    throw new Error(
      "LONG take profit must be above limit price"
    );
  }

  if (
    effectiveStopLoss !== null &&
    effectiveStopLoss >= price
  ) {
    throw new Error(
      "LONG stop loss must be below limit price"
    );
  }
}

if (targetPositionSide === "SHORT") {
  if (
    effectiveTakeProfit !== null &&
    effectiveTakeProfit >= price
  ) {
    throw new Error(
      "SHORT take profit must be below limit price"
    );
  }

  if (
    effectiveStopLoss !== null &&
    effectiveStopLoss <= price
  ) {
    throw new Error(
      "SHORT stop loss must be above limit price"
    );
  }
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

// --------------------------------------------------
// Validate REDUCE-ONLY position and pending quantity
// --------------------------------------------------

if (isReduceOnly) {
  const positionMode = String(
    account.positionMode || ""
  ).trim().toUpperCase();

  if (!["ONE_WAY", "HEDGE"].includes(positionMode)) {
    throw new Error("Invalid account position mode");
  }

  let positionWhere = {
    accountId,
    symbol,
    status: "OPEN",
  };

  if (positionMode === "HEDGE") {
    const positionSide = String(
      order.positionSide || ""
    ).trim().toUpperCase();

    if (!["LONG", "SHORT"].includes(positionSide)) {
      throw new Error(
        "Hedge reduce-only order requires valid positionSide"
      );
    }

    positionWhere.side = positionSide;
  }

  const positions = await TradingPosition.findAll({
    where: positionWhere,
    transaction,
    lock: transaction.LOCK.UPDATE,
  });

  if (positions.length !== 1) {
    throw new Error(
      "Reduce-only requires exactly one matching OPEN position"
    );
  }

  const position = positions[0];
  const positionQuantity = Number(position.quantity);

  if (
    !Number.isFinite(positionQuantity) ||
    positionQuantity <= 0
  ) {
    throw new Error("Invalid position quantity");
  }

  const closeSide =
    position.side === "LONG" ? "SELL" : "BUY";

  if (order.side !== closeSide) {
    throw new Error(
      "Reduce-only order side does not match position closing side"
    );
  }

  // Reduce-only orders cannot carry TP/SL.
  if (
    effectiveTakeProfit !== null ||
    effectiveStopLoss !== null
  ) {
    throw new Error(
      "TP/SL cannot be attached to a reduce-only order"
    );
  }

  const pendingOrders = await TradingOrder.findAll({
    where: {
      accountId,
      symbol,
      side: order.side,
      reduceOnly: true,
      status: ["OPEN", "PARTIALLY_FILLED"],
      ...(positionMode === "HEDGE"
        ? { positionSide: order.positionSide }
        : {}),
    },
    attributes: [
      "id",
      "quantity",
      "filledQuantity",
    ],
    transaction,
    lock: transaction.LOCK.UPDATE,
  });

  const otherPendingQuantity = pendingOrders.reduce(
    (total, pendingOrder) => {
      // Exclude the order currently being modified.
      if (String(pendingOrder.id) === String(order.id)) {
        return total;
      }

      const pendingOrderQuantity = Number(
        pendingOrder.quantity
      );

      const pendingFilledQuantity = Number(
        pendingOrder.filledQuantity || 0
      );

      if (
        !Number.isFinite(pendingOrderQuantity) ||
        pendingOrderQuantity <= 0 ||
        !Number.isFinite(pendingFilledQuantity) ||
        pendingFilledQuantity < 0 ||
        pendingFilledQuantity > pendingOrderQuantity
      ) {
        throw new Error(
          "Invalid pending reduce-only order quantity"
        );
      }

      return (
        total +
        (pendingOrderQuantity - pendingFilledQuantity)
      );
    },
    0
  );

  console.log("🔍 REDUCE ONLY MODIFY DEBUG", {
  tradeId,
  orderId: order.id,
  orderQuantity: oldQuantity,
  filledQuantity,
  requestedQuantity: quantity,
  newRemainingQuantity,
  positionQuantity,
  otherPendingQuantity,
  totalRequestedClose:
    newRemainingQuantity + otherPendingQuantity,
});

  if (
    newRemainingQuantity + otherPendingQuantity >
    positionQuantity + 0.00000001
  ) {
    throw new Error(
      "Reduce-only orders exceed available position quantity"
    );
  }
}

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

// Update saved idempotency response after modification.
if (order.idempotencyResponse) {
  const savedData =
    typeof order.idempotencyResponse === "string"
      ? JSON.parse(order.idempotencyResponse)
      : order.idempotencyResponse;

  if (savedData?.response?.order) {
    Object.assign(savedData.response.order, {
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
    });

    if (savedData.response.reservation) {
      savedData.response.reservation.margin = round(newMargin);
      savedData.response.reservation.totalRequired = round(newMargin);
    }

    await order.update(
      {
        idempotencyResponse: JSON.stringify(savedData),
      },
      { transaction }
    );
  }
}
   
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
