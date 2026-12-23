const {
  TradingAccount,
  TradingOrder,
  TradingOrderFill,
  TradingPosition,
  TradingPositionProtection,
  TradingTransaction,
} = require("../../../../models/trading");

const marketStream = require(
  "../../../../websocket/binance_market_stream.service"
);
const marketEvents = require(
  "../../event/market_event.service"
);
const { sendToAccount } = require(
  "../../../../websocket/trading_client_ws.service"
);

const sequelize = require("../../../../config/db");

const {
  calculateNotional,
  calculateMargin,
  calculateFee,
} = require("../../calculations/trading_calculation.service");

const {
  applyPositionFill,
} = require("../../positions/position_engine.service");

const {
  registerTpSlSymbol,
  releaseTpSlSymbolIfUnused,
} = require("../../risk/protection/tp_sl_execution.service");

// --------------------------------------------------
// State
// --------------------------------------------------

const requiredSymbols = new Set();
const executingOrderIds = new Set();
const checkingSymbols = new Map();
const symbolSyncQueues = new Map();
let listenerAttached = false;

// --------------------------------------------------
// Require symbol
// --------------------------------------------------

const requireLimitOrderSymbol = (symbol) => {
  if (!symbol) return;

  const normalizedSymbol = String(symbol)
    .trim()
    .toUpperCase();

  if (requiredSymbols.has(normalizedSymbol)) {
    return;
  }

  marketStream.requireSharedData(
    normalizedSymbol,
  );

  requiredSymbols.add(normalizedSymbol);

  console.log(
    `🟡 LIMIT ORDER EXECUATION SUBSCRIBED | ${normalizedSymbol}`
  );
};

// --------------------------------------------------
// Release symbol
// --------------------------------------------------

const releaseLimitOrderSymbol = (symbol) => {
  if (!symbol) return;

  const normalizedSymbol = String(symbol)
    .trim()
    .toUpperCase();

  if (!requiredSymbols.has(normalizedSymbol)) {
    return;
  }

  marketStream.releaseSharedData(
    normalizedSymbol
  );

  requiredSymbols.delete(normalizedSymbol);

  console.log(
    `⚪ LIMIT ORDER EXECUATION RELEASED | ${normalizedSymbol}`
  );
};

// --------------------------------------------------
// Synchronize LIMIT order market-data subscription
// --------------------------------------------------

const syncLimitOrderSymbol = async (symbol) => {
  if (!symbol) return;

  const normalizedSymbol = String(symbol)
    .trim()
    .toUpperCase();

  if (!normalizedSymbol) return;

  const previousSync =
    symbolSyncQueues.get(normalizedSymbol) ||
    Promise.resolve();

  const currentSync = previousSync
    .catch(() => {})
    .then(async () => {
      const openOrderCount = await TradingOrder.count({
        where: {
          symbol: normalizedSymbol,
          orderType: "LIMIT",
          status: ["OPEN", "PARTIALLY_FILLED"],
        },
      });

      if (openOrderCount > 0) {
        requireLimitOrderSymbol(normalizedSymbol);
      } else {
        releaseLimitOrderSymbol(normalizedSymbol);
      }

      return openOrderCount;
    });

  symbolSyncQueues.set(normalizedSymbol, currentSync);

  try {
    return await currentSync;
  } finally {
    if (
      symbolSyncQueues.get(normalizedSymbol) === currentSync
    ) {
      symbolSyncQueues.delete(normalizedSymbol);
    }
  }
};

// --------------------------------------------------
// Load OPEN limit orders
// --------------------------------------------------

const loadOpenLimitOrders = async () => {
  const orders = await TradingOrder.findAll({
    where: {
      orderType: "LIMIT",
      status: ["OPEN", "PARTIALLY_FILLED"],
    },
    attributes: [
      "id",
      "tradeId",
      "accountId",
      "symbol",
      "side",
      "quantity",
      "price",
      "filledQuantity",
      "leverage",
      "marginMode",
      "reduceOnly",
      "takeProfit",
      "stopLoss",
      "status",
    ],
    order: [["id", "ASC"]],
  });

  for (const order of orders) {
    requireLimitOrderSymbol(order.symbol);
  }

  console.log(
    `📋 LIMIT ORDERS RESTORED | ${orders.length}`
  );

  return orders;
};

// --------------------------------------------------
// Check whether order should trigger
// --------------------------------------------------

const shouldTriggerLimitOrder = (
  order,
  marketData
) => {
  if (!order || !marketData) {
    return false;
  }

  const limitPrice = Number(order.price);

  if (!Number.isFinite(limitPrice)) {
    return false;
  }

  if (order.side === "BUY") {
    const askPrice = Number(
      marketData.askPrice
    );

    if (!Number.isFinite(askPrice)) {
      return false;
    }

    return askPrice <= limitPrice;
  }

  if (order.side === "SELL") {
    const bidPrice = Number(
      marketData.bidPrice
    );

    if (!Number.isFinite(bidPrice)) {
      return false;
    }

    return bidPrice >= limitPrice;
  }

  return false;
};




const runOpenLimitOrderScan = async (symbol = null) => {
  const normalizedSymbol = symbol
    ? String(symbol).trim().toUpperCase()
    : null;

  try {
    const where = {
      orderType: "LIMIT",
      status: ["OPEN", "PARTIALLY_FILLED"],
    };

    // Only fetch orders belonging to the updated symbol.
    if (normalizedSymbol) {
      where.symbol = normalizedSymbol;
    }

    const orders = await TradingOrder.findAll({
      where,
      attributes: [
        "id",
        "tradeId",
        "accountId",
        "symbol",
        "side",
        "quantity",
        "price",
        "filledQuantity",
        "leverage",
        "marginMode",
        "reduceOnly",
        "takeProfit",
        "stopLoss",
        "status",
      ],
      order: [["id", "ASC"]],
    });

    for (const order of orders) {
      if (executingOrderIds.has(order.id)) {
        continue;
      }

      const orderSymbol = String(order.symbol)
        .trim()
        .toUpperCase();

      const marketData = marketStream.getMarketData(orderSymbol);

      if (!marketData) {
        continue;
      }

      if (!shouldTriggerLimitOrder(order, marketData)) {
        continue;
      }

      executingOrderIds.add(order.id);

      try {
        await executeLimitOrder(order);
      } catch (error) {
        console.error( 
          `❌ LIMIT ORDER EXECUTION FAILED | orderId=${order.id}`,
          error.stack || error
        );
      } finally {
        executingOrderIds.delete(order.id);
      }
    }
  } catch (error) { 
    console.error(
      "❌ LIMIT ORDER SCAN FAILED",
      {
        symbol: normalizedSymbol || "ALL",
        name: error.name,
        message: error.message,
        original: error.original?.message,
        parent: error.parent?.message,
        stack: error.stack,
      }
    );

    throw error;
  }
};




const checkOpenLimitOrders = async (symbol = null) => {
  const normalizedSymbol = symbol
    ? String(symbol).trim().toUpperCase()
    : null;

  
// Global scan: route every symbol through its own queue.
if (!normalizedSymbol) {
  const openOrders = await TradingOrder.findAll({
    where: {
      orderType: "LIMIT",
      status: ["OPEN", "PARTIALLY_FILLED"],
    },
    attributes: ["symbol"],
    group: ["symbol"],
    raw: true,
  });

  const symbols = openOrders
    .map((order) => String(order.symbol).trim().toUpperCase())
    .filter(Boolean);

  const results = [];

  for (const currentSymbol of symbols) {
    const result = await checkOpenLimitOrders(currentSymbol);
    results.push(result);
  }

  return results;
}


  let state = checkingSymbols.get(normalizedSymbol);

  if (!state) {
    state = {
      running: false,
      pending: false,
      waiters: [],
    };

    checkingSymbols.set(normalizedSymbol, state);
  }

  return new Promise((resolve, reject) => {
    // All requests during one active scan share one pending scan.
    state.pending = true;
    state.waiters.push({ resolve, reject });

    if (state.running) {
      return;
    }

    state.running = true;

    void (async () => {
      while (state.pending) {
        state.pending = false;

        const currentWaiters = state.waiters;
        state.waiters = [];

        try {
          const result = await runOpenLimitOrderScan(
            normalizedSymbol
          );

          for (const waiter of currentWaiters) {
            waiter.resolve(result);
          }
        } catch (error) {
          for (const waiter of currentWaiters) {
            waiter.reject(error);
          }
        }
      }

      state.running = false;

      if (checkingSymbols.get(normalizedSymbol) === state) {
        checkingSymbols.delete(normalizedSymbol);
      }
    })();
  });
};





// --------------------------------------------------
// Execute triggered order
// --------------------------------------------------

const executeLimitOrder = async (
  order,
) => {
  const transaction =
    await sequelize.transaction();

  try {
    // --------------------------------------------------
    // Lock the LIMIT order
    // --------------------------------------------------

    const lockedOrder =
      await TradingOrder.findOne({
        where: {
          id: order.id,
          orderType: "LIMIT",
          status: ["OPEN", "PARTIALLY_FILLED"],
        },
        transaction,
        lock: transaction.LOCK.UPDATE,
      });

    // Already executed by another worker/event
    if (!lockedOrder) {
      await transaction.rollback();
      return;
    }

    // --------------------------------------------------
    // Get fresh market data
    // --------------------------------------------------

    const symbol = String(
      lockedOrder.symbol
    )
      .trim()
      .toUpperCase();

    const side = String(
      lockedOrder.side
    )
      .trim()
      .toUpperCase();

const originalQuantity = Number(lockedOrder.quantity);
const alreadyFilledQuantity = Number(lockedOrder.filledQuantity || 0);
const leverage = Number(lockedOrder.leverage);
const limitPrice = Number(lockedOrder.price);

const remainingQuantity = Number(
  (originalQuantity - alreadyFilledQuantity).toFixed(8)
);

if (
  !["BUY", "SELL"].includes(side) ||
  !Number.isFinite(originalQuantity) ||
  originalQuantity <= 0 ||
  !Number.isFinite(alreadyFilledQuantity) ||
  alreadyFilledQuantity < 0 ||
  alreadyFilledQuantity >= originalQuantity ||
  !Number.isFinite(remainingQuantity) ||
  remainingQuantity <= 0 ||
  !Number.isFinite(leverage) ||
  leverage < 1 ||
  !Number.isFinite(limitPrice) ||
  limitPrice <= 0
) {
  throw new Error(
    `Invalid LIMIT order execution data | orderId=${lockedOrder.id}`
  );
}

    const freshMarketData =
      marketStream.getMarketData(symbol);


    if (!freshMarketData) {
      throw new Error(
        `Live market data unavailable for ${symbol}`
      );
    }

    if (!marketStream.isPriceFresh(symbol)) {
  throw new Error(
    `Market data for ${symbol} is stale. LIMIT execution skipped.`
  );
}

    // --------------------------------------------------
    // Verify trigger again after acquiring DB lock
    // --------------------------------------------------

    if (
      !shouldTriggerLimitOrder(
        lockedOrder,
        freshMarketData
      )
    ) {
      await transaction.rollback();
      return;
    }

// --------------------------------------------------
// Execute full remaining LIMIT quantity
// --------------------------------------------------

let quantity = Number(
  remainingQuantity.toFixed(8)
);

if (!Number.isFinite(quantity) || quantity <= 0) {
  await transaction.rollback();
  return;
}
 
    // --------------------------------------------------
    // Execution price
    // --------------------------------------------------

    const executionPrice =
      side === "BUY"
        ? Number(freshMarketData.askPrice)
        : Number(freshMarketData.bidPrice);

    if (
      !Number.isFinite(executionPrice) ||
      executionPrice <= 0
    ) {
      throw new Error(
        `Invalid execution price for ${symbol}`
      );
    }

    // --------------------------------------------------
    // Safety check
    // --------------------------------------------------

    if (side === "BUY" &&
      executionPrice > limitPrice) {
      await transaction.rollback();
      return;
    }

    if (side === "SELL" &&
      executionPrice < limitPrice) {
      await transaction.rollback();
      return;
    }

    // --------------------------------------------------
    // Position values
    // --------------------------------------------------


    let notional = calculateNotional(quantity, executionPrice);

    let margin = calculateMargin(notional, leverage);

const FEE_RATE = Number(
  process.env.TRADING_FEE_RATE || 0.0004
);

if (
  !Number.isFinite(notional) ||
  notional <= 0 ||
  !Number.isFinite(margin) ||
  margin < 0 ||
  !Number.isFinite(FEE_RATE) ||
  FEE_RATE < 0
) {
  throw new Error("Invalid LIMIT execution financial values");
}

let fee = calculateFee(notional, FEE_RATE);

if (!Number.isFinite(fee) || fee < 0) {
  throw new Error("Invalid LIMIT execution fee");
}

    // --------------------------------------------------
    // Get account with lock
    // --------------------------------------------------

    const account =
      await TradingAccount.findOne({
        where: {
          accountId:
            lockedOrder.accountId,
          status: "ACTIVE",
        },
        transaction,
        lock: transaction.LOCK.UPDATE,
      });

    if (!account) {
      throw new Error(
        "Active trading account not found"
      );
    }

    const accountMarginMode = String(
  account.marginMode || "ISOLATED"
).trim().toUpperCase();

const orderMarginMode = String(
  lockedOrder.marginMode || ""
).trim().toUpperCase();

if (!["CROSS", "ISOLATED"].includes(accountMarginMode)) {
  throw new Error("Invalid account margin mode");
}

if (orderMarginMode !== accountMarginMode) {
  throw new Error(
    `LIMIT order margin mode does not match account margin mode: ${accountMarginMode}`
  );
}

    // --------------------------------------------------
// Validate REDUCE-ONLY position before execution
// --------------------------------------------------

const isReduceOnly = Boolean(lockedOrder.reduceOnly);

let cancelRemainingReduceOnly = false;
let reduceOnlyPosition = null;
let clearMainTpSlAfterFill = false;


if (isReduceOnly) {
  const positionWhere = {
    accountId: lockedOrder.accountId,
    symbol,
    status: "OPEN",
  };

  if (account.positionMode === "HEDGE") {
    positionWhere.side = lockedOrder.positionSide;
  }

  const positions = await TradingPosition.findAll({
    where: positionWhere,
    transaction,
    lock: transaction.LOCK.UPDATE,
  });

  if (positions.length > 1) {
    throw new Error(
      `Multiple OPEN positions found for REDUCE-ONLY order ${lockedOrder.id}`
    );
  }

  const position = positions[0];
  reduceOnlyPosition = position;

  if (!position) {
   const savedData = lockedOrder.idempotencyResponse
  ? typeof lockedOrder.idempotencyResponse === "string"
    ? JSON.parse(lockedOrder.idempotencyResponse)
    : lockedOrder.idempotencyResponse
  : null;

if (savedData?.response?.order) {
  savedData.response.order.status = "CANCELLED";
}

await lockedOrder.update(
  {
    status: "CANCELLED",
    ...(savedData
      ? { idempotencyResponse: JSON.stringify(savedData) }
      : {}),
  },
  { transaction }
);

    await transaction.commit();

    try {
      await syncLimitOrderSymbol(symbol);
    } catch (error) {
      console.error("LIMIT subscription sync failed:", error.message);
    }

    try {
      sendToAccount(lockedOrder.accountId, {
        type: "LIMIT_ORDER_CANCELLED",
        orderId: lockedOrder.id,
        symbol,
        status: "CANCELLED",
        reason: "REDUCE_ONLY_POSITION_NOT_FOUND",
        timestamp: Date.now(),
      });
    } catch (error) {
      console.error("Cancellation notification failed:", error.message);
    }

    return {
      success: true,
      executedQuantity: 0,
      cancelled: true,
      order: lockedOrder,
    };
  }

  const positionQuantity = Number(position.quantity);
  const positionSide = String(position.side).toUpperCase();

  const expectedCloseSide =
    positionSide === "LONG" ? "SELL" : "BUY";

  if (
    !Number.isFinite(positionQuantity) ||
    positionQuantity <= 0 ||
    side !== expectedCloseSide
  ) {
   const savedData = lockedOrder.idempotencyResponse
  ? typeof lockedOrder.idempotencyResponse === "string"
    ? JSON.parse(lockedOrder.idempotencyResponse)
    : lockedOrder.idempotencyResponse
  : null;

if (savedData?.response?.order) {
  savedData.response.order.status = "CANCELLED";
}

await lockedOrder.update(
  {
    status: "CANCELLED",
    ...(savedData
      ? { idempotencyResponse: JSON.stringify(savedData) }
      : {}),
  },
  { transaction }
);

    await transaction.commit();

    try {
      await syncLimitOrderSymbol(symbol);
    } catch (error) {
      console.error("LIMIT subscription sync failed:", error.message);
    }

    try {
      sendToAccount(lockedOrder.accountId, {
        type: "LIMIT_ORDER_CANCELLED",
        orderId: lockedOrder.id,
        symbol,
        status: "CANCELLED",
        reason: "REDUCE_ONLY_POSITION_MISMATCH",
        timestamp: Date.now(),
      });
    } catch (error) {
      console.error("Cancellation notification failed:", error.message);
    }

    return {
      success: true,
      executedQuantity: 0,
      cancelled: true,
      order: lockedOrder,
    };
  }

  if (remainingQuantity > positionQuantity + 0.00000001) {
    quantity = Number(
      Math.min(quantity, positionQuantity).toFixed(8)
    );

    cancelRemainingReduceOnly = true;
  }

  if (quantity <= 0) {
    throw new Error("Invalid REDUCE-ONLY execution quantity");
  }
  // --------------------------------------------------
// RECONCILE TP/SL AFTER ACTUAL REDUCE-ONLY LIMIT FILL
// --------------------------------------------------

const activeProtections =
  await TradingPositionProtection.findAll({
    where: {
      positionId: reduceOnlyPosition.id,
      status: "ACTIVE",
    },
    transaction,
    lock: transaction.LOCK.UPDATE,
  });

const protectionTotal = Number(
  activeProtections.reduce(
    (total, protection) =>
      total + Number(protection.quantity || 0),
    0
  ).toFixed(8)
);

const mainQuantity = Number(
  (positionQuantity - protectionTotal).toFixed(8)
);

if (mainQuantity < -0.00000001) {
  throw new Error(
    "Protection allocation exceeds open position quantity"
  );
}

// Main TP/SL quantity is consumed first.
const protectionCloseQuantity = Number(
  Math.max(
    0,
    quantity - Math.max(0, mainQuantity)
  ).toFixed(8)
);

const updatedProtections = activeProtections.map(
  (protection) => ({
    protection,
    quantity: Number(protection.quantity),
  })
);

if (protectionCloseQuantity > 0.00000001) {
  if (protectionTotal <= 0) {
    throw new Error("Invalid active protection allocation");
  }

  let remainingToReduce = protectionCloseQuantity;

  // Reduce Additional TP/SL quantities equally.
  while (remainingToReduce > 0.00000001) {
    const eligible = updatedProtections.filter(
      (item) => item.quantity > 0.00000001
    );

    if (eligible.length === 0) {
      throw new Error(
        "Unable to reconcile protection quantities"
      );
    }

    const equalReduction =
      remainingToReduce / eligible.length;

    let totalReduced = 0;

    for (const item of eligible) {
      const reduction = Math.min(
        item.quantity,
        equalReduction
      );

      item.quantity = Number(
        (item.quantity - reduction).toFixed(8)
      );

      totalReduced = Number(
        (totalReduced + reduction).toFixed(8)
      );
    }

    if (totalReduced <= 0) {
      throw new Error(
        "Protection quantity reduction failed"
      );
    }

    remainingToReduce = Number(
      (remainingToReduce - totalReduced).toFixed(8)
    );
  }

  for (const item of updatedProtections) {
    await item.protection.update(
      item.quantity <= 0.00000001
        ? {
            quantity: 0,
            status: "CANCELLED",
          }
        : {
            quantity: item.quantity,
          },
      { transaction }
    );
  }
}

// Check whether Main TP/SL allocation is exhausted.
const remainingPositionQuantity = Number(
  (positionQuantity - quantity).toFixed(8)
);

const remainingProtectionQuantity = Number(
  updatedProtections.reduce(
    (total, item) => total + item.quantity,
    0
  ).toFixed(8)
);

const remainingMainQuantity = Number(
  (
    remainingPositionQuantity -
    remainingProtectionQuantity
  ).toFixed(8)
);

clearMainTpSlAfterFill =
  remainingPositionQuantity > 0.00000001 &&
  remainingMainQuantity <= 0.00000001;
}

notional = calculateNotional(quantity, executionPrice);
margin = calculateMargin(notional, leverage);
fee = calculateFee(notional, FEE_RATE);

if (
  !Number.isFinite(notional) ||
  notional <= 0 ||
  !Number.isFinite(margin) ||
  margin < 0 ||
  !Number.isFinite(fee) ||
  fee < 0
) {
  throw new Error("Invalid adjusted LIMIT execution values");
}

    // --------------------------------------------------
    // Reserved values from LIMIT creation
    // --------------------------------------------------


    const reservedNotional = calculateNotional(
      quantity,
      limitPrice
    );


    const reservedMargin = isReduceOnly
      ? 0
      : calculateMargin(reservedNotional, leverage);



    // --------------------------------------------------
    // Account current values
    // --------------------------------------------------

    const oldBalance =
      Number(account.balance);

    const oldAvailableBalance =
      Number(account.availableBalance);

    const oldUsedMargin =
      Number(account.usedMargin);

    const oldTotalFees =
      Number(account.totalFees);


// --------------------------------------------------
// Read and reconcile reserved MARGIN ledger
// --------------------------------------------------

const marginTransactions = await TradingTransaction.findAll({
  where: {
    accountId: lockedOrder.accountId,
    type: "MARGIN",
    referenceType: "ORDER",
    referenceId: lockedOrder.id,
  },
  transaction,
  lock: transaction.LOCK.UPDATE,
});

const reservationTransactions = marginTransactions.filter(
  (item) => {
    const description = String(item.description || "");

    return (
      description.startsWith("Margin reserved for LIMIT ") ||
      description.startsWith(
        "Margin reservation adjusted for modified LIMIT "
      ) ||
      description.startsWith(
        "No margin reserved for reduce-only LIMIT "
      ) ||
      description.startsWith("LIMIT ")
    );
  }
);

if (reservationTransactions.length !== 1) {
  throw new Error(
    `Expected exactly one LIMIT margin reservation | orderId=${lockedOrder.id} | found=${reservationTransactions.length}`
  );
}

const marginTransaction = reservationTransactions[0];



const previousMarginAmount = Number(marginTransaction.amount);

if (
  !Number.isFinite(previousMarginAmount) ||
  previousMarginAmount > 0.00000001
) {
  throw new Error(
    `Invalid reserved MARGIN ledger amount | orderId=${lockedOrder.id}`
  );
}

const remainingReservedMargin = Math.abs(previousMarginAmount);

// On final fill, consume the exact remaining ledger reservation.
const isFinalFill =
  quantity >= remainingQuantity - 0.00000001;

const marginToRelease = isFinalFill
  ? remainingReservedMargin
  : Math.min(reservedMargin, remainingReservedMargin);

console.log("🔍 LIMIT MARGIN RECONCILIATION", {
  orderId: lockedOrder.id,
  reservedMargin,
  previousMarginAmount,
  marginToRelease,
  isFinalFill,
});

    // --------------------------------------------------
    // Convert reservation to actual fill
    // --------------------------------------------------

    // const newBalance =
    //   oldBalance - fee;

    // const newAvailableBalance =
    //   oldAvailableBalance +
    //   (reservedMargin - margin) +
    //   (reservedFee - fee);



    // --------------------------------------------------
    // Create position
    // --------------------------------------------------

    const rawMarkPrice = Number(freshMarketData.markPrice);
const executionMarkPrice =
  Number.isFinite(rawMarkPrice) && rawMarkPrice > 0
    ? rawMarkPrice
    : executionPrice;

    const positionResult = await applyPositionFill({
      accountId: lockedOrder.accountId,
      symbol,
      orderSide: side,
      quantity,
      price: executionPrice,
      markPrice: executionMarkPrice,
      leverage,
      marginMode: lockedOrder.marginMode,
      positionSide: lockedOrder.positionSide || null,
      reduceOnly: Boolean(lockedOrder.reduceOnly),
      takeProfit: lockedOrder.takeProfit,
      stopLoss: lockedOrder.stopLoss,
      transaction,
      excludeOrderId: lockedOrder.id,
    });

    const position = positionResult.position;

    // Clear exhausted Main TP/SL.
// Additional protections remain untouched.
if (
  clearMainTpSlAfterFill &&
  position &&
  position.status === "OPEN"
) {
  await position.update(
    {
      takeProfit: null,
      stopLoss: null,
    },
    { transaction } 
  );
}

    const netMarginChange = Number(
      positionResult.netMarginChange
    );

    const realizedPnl = Number(
      positionResult.realizedPnl
    );

    const fillSegments = positionResult.fillSegments;

if (!Array.isArray(fillSegments) || fillSegments.length === 0) {
  throw new Error("Invalid position fill segments");
}

let totalSegmentQuantity = 0;

for (const segment of fillSegments) {
  const segmentQuantity = Number(segment.quantity);
  const segmentRealizedPnl = Number(segment.realizedPnl);

  if (
    !segment.positionId ||
    !Number.isFinite(segmentQuantity) ||
    segmentQuantity <= 0 ||
    !Number.isFinite(segmentRealizedPnl)
  ) {
    throw new Error("Invalid position fill segment data");
  }

  totalSegmentQuantity += segmentQuantity;
}

if (Math.abs(totalSegmentQuantity - quantity) > 0.00000001) {
  throw new Error(
    `Fill segment quantity mismatch | expected=${quantity} actual=${totalSegmentQuantity}`
  );
}

    if (
      !Number.isFinite(netMarginChange) ||
      !Number.isFinite(realizedPnl)
    ) {
      throw new Error("Invalid position accounting result");
    }

    if (isReduceOnly && netMarginChange > 0) {
      throw new Error(
        "Reduce-only execution cannot require additional margin"
      );
    }

    const additionalMarginRequired = Math.max(
      0,
      netMarginChange - marginToRelease
    );

   if (
  additionalMarginRequired > 0 &&
  oldAvailableBalance < additionalMarginRequired
) {
  throw new Error("Insufficient available balance for margin adjustment");
}

    const newBalance = oldBalance + realizedPnl;

    const newAvailableBalance =
      oldAvailableBalance +
      marginToRelease  -
      netMarginChange +
      realizedPnl;

    const newUsedMargin =
      oldUsedMargin -
      marginToRelease  +
      netMarginChange;

    const newTotalFees = oldTotalFees + fee;

    // --------------------------------------------------
    // Create fill
    // --------------------------------------------------

   const fills = [];

const totalExecutionFee = Number(fee.toFixed(8));
let allocatedFee = 0;

for (let i = 0; i < fillSegments.length; i++) {
  const segment = fillSegments[i];

  let segmentFee;

  if (i === fillSegments.length - 1) {
    // Last segment receives the rounding remainder.
    segmentFee = Number(
      (totalExecutionFee - allocatedFee).toFixed(8)
    );
  } else {
    segmentFee = Number(
      (
        totalExecutionFee *
        (Number(segment.quantity) / quantity)
      ).toFixed(8)
    );

    allocatedFee = Number(
      (allocatedFee + segmentFee).toFixed(8)
    );
  }

  const fill = await TradingOrderFill.create(
    {
      orderId: lockedOrder.id,
      accountId: lockedOrder.accountId,
      positionId: segment.positionId,
      symbol,
      side,
      quantity: Number(segment.quantity),
      price: executionPrice,
      fee: segmentFee,
      realizedPnl: Number(segment.realizedPnl),
    },
    { transaction }
  );

  fills.push(fill);
}
    // --------------------------------------------------
    // Update LIMIT order
    // --------------------------------------------------

   const newFilledQuantity = Number(
  (alreadyFilledQuantity + quantity).toFixed(8)
);

const isFullyFilled =
  newFilledQuantity >= originalQuantity - 0.00000001;

const newOrderStatus = cancelRemainingReduceOnly
  ? "CANCELLED"
  : isFullyFilled
    ? "FILLED"
    : "PARTIALLY_FILLED";

const previousAveragePrice =
  Number(lockedOrder.averagePrice || 0);

const newAveragePrice = Number(
  (
    (
      alreadyFilledQuantity * previousAveragePrice +
      quantity * executionPrice
    ) / newFilledQuantity
  ).toFixed(8)
);

const cumulativeFee = Number(
  (Number(lockedOrder.fee || 0) + fee).toFixed(8)
);

await lockedOrder.update(
  {
    status: newOrderStatus,
    filledQuantity: newFilledQuantity,
    averagePrice: newAveragePrice,
    fee: cumulativeFee,
  },
  {
    transaction,
  }
);

    // --------------------------------------------------
    // Update account
    // --------------------------------------------------

    await account.update(
      {
        balance:
          Number(
            newBalance.toFixed(8)
          ),

        availableBalance:
          Number(
            newAvailableBalance.toFixed(8)
          ),

        usedMargin:
          Number(
            newUsedMargin.toFixed(8)
          ),

        totalFees:
          Number(
            newTotalFees.toFixed(8)
          ),
      },
      {
        transaction,
      }
    );


   // --------------------------------------------------
// Update idempotency response after execution
// --------------------------------------------------

if (lockedOrder.idempotencyResponse) {
  const savedData =
    typeof lockedOrder.idempotencyResponse === "string"
      ? JSON.parse(lockedOrder.idempotencyResponse)
      : lockedOrder.idempotencyResponse;

  if (savedData?.response?.order) {
    savedData.response.order.status = newOrderStatus;
    savedData.response.order.filledQuantity = newFilledQuantity;
    savedData.response.order.averagePrice = newAveragePrice;
    savedData.response.order.fee = cumulativeFee;
    savedData.response.order.remainingQuantity = Number(
      (originalQuantity - newFilledQuantity).toFixed(8)
    );
  }

  await lockedOrder.update(
    {
      idempotencyResponse: JSON.stringify(savedData),
    },
    { transaction }
  );
}
  



 // --------------------------------------------------
// Update reserved MARGIN transaction
// --------------------------------------------------
const updatedMarginAmount = Number(
  (previousMarginAmount + marginToRelease).toFixed(8)
);

await marginTransaction.update(
  {
    amount:
      Math.abs(updatedMarginAmount) < 0.00000001
        ? 0
        : updatedMarginAmount,

    description:
      `LIMIT ${side} ${symbol} | Filled: ${newFilledQuantity}/${originalQuantity}`,
  },
  {
    transaction,
  }
);


    // --------------------------------------------------
    // Commit
    // --------------------------------------------------

    await transaction.commit();

    // --------------------------------------------------
// Notify cancelled REDUCE-ONLY orders
// --------------------------------------------------

const cancelledOrders = positionResult.cancelledOrders || [];

for (const cancelledOrder of cancelledOrders) {
  try {
    sendToAccount(cancelledOrder.accountId, {
      type: "LIMIT_ORDER_CANCELLED",
      accountId: cancelledOrder.accountId,
      orderId: cancelledOrder.id,
      tradeId: cancelledOrder.tradeId,
      symbol: cancelledOrder.symbol,
      status: "CANCELLED",
      reason: "POSITION_CLOSED_OR_REVERSED",
      timestamp: Date.now(),
    });
  } catch (notificationError) {
    console.error(
      `❌ REDUCE-ONLY CANCELLATION NOTIFICATION FAILED | orderId=${cancelledOrder.id}`,
      notificationError.message
    );
  }
}

if (cancelledOrders.length > 0) {
  try {
    await syncLimitOrderSymbol(symbol);
  } catch (syncError) {
    console.error(
      `❌ CANCELLED ORDERS SUBSCRIPTION SYNC FAILED | symbol=${symbol}`,
      syncError.message
    );
  }
}

    // Sync symbol subscription after order execution.
if (
  lockedOrder.status === "FILLED" ||
  lockedOrder.status === "CANCELLED"
) {
  try {
    await syncLimitOrderSymbol(symbol);
  } catch (syncError) {
    console.error(
      `❌ LIMIT ORDER SUBSCRIPTION SYNC FAILED | orderId=${lockedOrder.id}`,
      syncError.message
    );
  }
}




// ----------------------------------------------
// Synchronize TP/SL monitoring after LIMIT fill
// ----------------------------------------------

try {
  const openPositionCount = await TradingPosition.count({
    where: {
      symbol,
      status: "OPEN",
    },
  });

  if (openPositionCount > 0) {
    await registerTpSlSymbol(symbol);
  } else {
    await releaseTpSlSymbolIfUnused(symbol);
  }
} catch (tpSlSyncError) {
  console.error(
    `❌ LIMIT TP/SL SUBSCRIPTION SYNC FAILED | symbol=${symbol}`,
    tpSlSyncError.message
  );
}

   console.log(
  `✅ LIMIT ORDER ${lockedOrder.status} | orderId=${lockedOrder.id} | ` +
  `${side} ${quantity} ${symbol} @ ${executionPrice}`
);

    console.log(
      `📌 LIMIT POSITION ${positionResult.action} | ` +
      `positionId=${position?.id || "N/A"} | ${quantity} ${symbol}`
    );

  try {
  sendToAccount(lockedOrder.accountId, {
   type:
  lockedOrder.status === "CANCELLED"
    ? "LIMIT_ORDER_CANCELLED"
    : lockedOrder.status === "FILLED"
      ? "LIMIT_ORDER_FILLED"
      : "LIMIT_ORDER_PARTIALLY_FILLED",

    accountId: lockedOrder.accountId,
    orderId: lockedOrder.id,
    tradeId: lockedOrder.tradeId,
    positionId: position?.id || null,
    symbol,
    status: lockedOrder.status,
    executedQuantity: quantity,
    filledQuantity: lockedOrder.filledQuantity,
    remainingQuantity: Number(
      (originalQuantity - Number(lockedOrder.filledQuantity)).toFixed(8)
    ),
    averagePrice: lockedOrder.averagePrice,
    fee: lockedOrder.fee,
    timestamp: Date.now(),
  });
} catch (notificationError) {
  console.error(
    `❌ LIMIT ORDER NOTIFICATION FAILED | orderId=${lockedOrder.id}`,
    notificationError.message
  );
}

    return {
  success: true,
  executedQuantity: quantity,
  order: lockedOrder,
  fills,
  positionResult,
  position: positionResult.position,
  account,
};

  } catch (error) {
    if (!transaction.finished) {
      await transaction.rollback();
    }

    console.error(
      `❌ LIMIT ORDER FILL FAILED | orderId=${order.id} |`,
      error.message
    );

    throw error;
  }
};

// --------------------------------------------------
// Start
// --------------------------------------------------

const startLimitOrderExecution = async () => {
  if (listenerAttached) {
    return;
  }

  await loadOpenLimitOrders();

  listenerAttached = true;

  marketEvents.on(
    "sharedMarketData",
    async (marketData) => {
      if (!marketData?.symbol) {
        return;
      }

      //   console.log(
      //       `📡 LIMIT MARKET DATA | ${marketData.symbol} | bid=${marketData.bidPrice} | ask=${marketData.askPrice}`
      //     );

      try {
        await checkOpenLimitOrders(marketData.symbol);
      } catch (error) {
        console.error(
          "❌ Limit order execution error:",
          error.message
        );
      }
    }
  );

  console.log(
    "🎯 Limit order execution service started"
  );
};

// --------------------------------------------------
// Exports
// --------------------------------------------------

module.exports = {
  startLimitOrderExecution,
  loadOpenLimitOrders,
  checkOpenLimitOrders,
  shouldTriggerLimitOrder,
  requireLimitOrderSymbol,
  releaseLimitOrderSymbol,
  syncLimitOrderSymbol,
};