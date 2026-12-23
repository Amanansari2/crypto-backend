
const {
  TradingAccount,
  TradingPosition,
  TradingOrder
} = require("../../../models/trading");

const {
  toNumber,
  round,
  calculateNotional,
  calculateMargin,
  calculateRealizedPnl,
  calculateReleasedMargin,
} = require("../calculations/trading_calculation.service");

const {
  calculatePositionRiskSnapshot,
} = require("../risk/position/position_risk.service");

// --------------------------------------------------
// Helpers
// --------------------------------------------------

const getOpeningSide = (side) =>
  side === "LONG" ? "BUY" : "SELL";


const validatePositionTpSl = ({
  side,
  entryPrice,
  currentPrice,
  takeProfit,
  stopLoss, 
}) => {
  if (
    !["LONG", "SHORT"].includes(side) ||
    !Number.isFinite(Number(entryPrice)) ||
    Number(entryPrice) <= 0 ||
    !Number.isFinite(Number(currentPrice)) ||
    Number(currentPrice) <= 0
  ) {
    throw new Error("Invalid position price data");
  }

  if (
    takeProfit != null &&
    (!Number.isFinite(Number(takeProfit)) || Number(takeProfit) <= 0)
  ) {
    throw new Error("Invalid take profit price");
  }

  if (
    stopLoss != null &&
    (!Number.isFinite(Number(stopLoss)) || Number(stopLoss) <= 0)
  ) {
    throw new Error("Invalid stop loss price");
  }

  if (takeProfit != null) {
    if (
      side === "LONG" &&
      (takeProfit <= entryPrice ||
        takeProfit <= currentPrice)
    ) {
      throw new Error(
        "LONG take profit must be above entry and current price"
      );
    }

    if (
      side === "SHORT" &&
      (takeProfit >= entryPrice ||
        takeProfit >= currentPrice)
    ) {
      throw new Error(
        "SHORT take profit must be below entry and current price"
      );
    }
  }

  if (stopLoss != null) {
    if (
      side === "LONG" &&
      stopLoss >= currentPrice
    ) {
      throw new Error(
        "LONG stop loss must be below current price"
      );
    }

    if (
      side === "SHORT" &&
      stopLoss <= currentPrice
    ) {
      throw new Error(
        "SHORT stop loss must be above current price"
      );
    }
  }
};


const cancelPendingReduceOnlyOrders = async ({
  accountId,
  symbol,
  positionSide,
  positionMode,
  transaction,
  excludeOrderId = null,
}) => {
  const where = {
    accountId,
    symbol,
    orderType: "LIMIT",
    reduceOnly: true,
    status: ["OPEN", "PARTIALLY_FILLED"],
  };

  // HEDGE mode: cancel only orders belonging to the closed side.
  if (positionMode === "HEDGE") {
    where.positionSide = positionSide;
  }

  const orders = await TradingOrder.findAll({
    where,
    transaction,
    lock: transaction.LOCK.UPDATE,
  });

  const cancelledOrders = [];

  for (const order of orders) {
    // Do not cancel the LIMIT order currently being executed.
    if (
      excludeOrderId != null &&
      String(order.id) === String(excludeOrderId)
    ) {
      continue;
    }

    let savedData = null;

    if (order.idempotencyResponse) {
      savedData =
        typeof order.idempotencyResponse === "string"
          ? JSON.parse(order.idempotencyResponse)
          : order.idempotencyResponse;

      if (savedData?.response?.order) {
        savedData.response.order.status = "CANCELLED";
        savedData.response.order.filledQuantity =
          Number(order.filledQuantity || 0);

        savedData.response.order.remainingQuantity = Number(
          (
            Number(order.quantity) -
            Number(order.filledQuantity || 0)
          ).toFixed(8)
        );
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

    cancelledOrders.push({
      id: order.id,
      tradeId: order.tradeId,
      accountId: order.accountId,
      symbol: order.symbol,
    });
  }

  return cancelledOrders;
};

const createPosition = async ({
  accountId,
  symbol,
  side,
  quantity,
  price,
  markPrice,
  leverage,
  marginMode,
   takeProfit = null,
  stopLoss = null,
  transaction,
}) => {
  const normalizedQuantity = round(quantity);

  const notional = calculateNotional(
    normalizedQuantity,
    price
  );

  const margin = calculateMargin(notional, leverage);

 const position = await TradingPosition.create(
  {
    accountId,
    symbol,
    side,
    quantity: normalizedQuantity,
    entryPrice: round(price),
    markPrice: round(markPrice),
    leverage,
    marginMode,
    takeProfit,
    stopLoss,
    margin: round(margin),
    unrealizedPnl: 0,
    realizedPnl: 0,
    status: "OPEN",
  },
  { transaction }
);

// Calculate and save ISOLATED liquidation price.
if (marginMode === "ISOLATED") {
  const riskSnapshot = await calculatePositionRiskSnapshot({
    position,
    markPrice: round(markPrice),
    transaction,
  });

  await position.update(
    {
      liquidationPrice: riskSnapshot.liquidationPrice ?? null,
    },
    { transaction }
  );
}

return position;


};

// --------------------------------------------------
// Apply Position Fill
// --------------------------------------------------

const applyPositionFill = async ({
  accountId,
  symbol,
  orderSide,
  quantity,
  price,
  markPrice = null,
  leverage,
  marginMode = "ISOLATED",
  positionSide = null,
  reduceOnly = false,
    takeProfit = undefined,
  stopLoss = undefined,
  transaction,
    excludeOrderId = null,
}) => {
  // ------------------------------------------------
  // Transaction validation
  // ------------------------------------------------

  if (!transaction) {
    throw new Error("Database transaction is required");
  }

  // ------------------------------------------------
  // Normalize inputs
  // ------------------------------------------------

  accountId = String(accountId || "").trim();

  symbol = String(symbol || "")
    .trim()
    .toUpperCase();

  orderSide = String(orderSide || "")
    .trim()
    .toUpperCase();

  positionSide = positionSide
    ? String(positionSide).trim().toUpperCase()
    : null;

  marginMode = String(marginMode || "ISOLATED")
    .trim()
    .toUpperCase();

  quantity = round(toNumber(quantity));
  price = toNumber(price);
  leverage = toNumber(leverage);

  markPrice =
    markPrice == null
      ? price
      : toNumber(markPrice);

  if (typeof reduceOnly !== "boolean") {
  throw new Error("reduceOnly must be a boolean");
}

const normalizeOptionalPrice = (value) => {
  if (value === undefined) return undefined;

  if (
    value === null ||
    (typeof value === "string" && value.trim() === "")
  ) {
    return null;
  }

  const parsed = toNumber(value);

  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error("Invalid TP/SL price");
  }

  return parsed;
};

takeProfit = normalizeOptionalPrice(takeProfit);
stopLoss = normalizeOptionalPrice(stopLoss);

  // ------------------------------------------------
  // Input validation
  // ------------------------------------------------

  if (!accountId || !symbol) {
    throw new Error("Account ID and symbol are required");
  }

  if (!["BUY", "SELL"].includes(orderSide)) {
    throw new Error("Order side must be BUY or SELL");
  }

  if (!Number.isFinite(quantity) || quantity <= 0) {
    throw new Error("Invalid order quantity");
  }

  if (!Number.isFinite(price) || price <= 0) {
    throw new Error("Invalid execution price");
  }

  if (!Number.isFinite(markPrice) || markPrice <= 0) {
    throw new Error("Invalid mark price");
  }

 if (!Number.isInteger(leverage) || leverage < 1) {
  throw new Error("Invalid leverage");
}

  if (!["ISOLATED", "CROSS"].includes(marginMode)) {
    throw new Error("Invalid margin mode");
  }

  // ------------------------------------------------
  // Lock account row
  // ------------------------------------------------

  const account = await TradingAccount.findOne({
    where: { accountId },
    transaction,
    lock: transaction.LOCK.UPDATE,
  });

  if (!account) {
    throw new Error("Trading account not found");
  }



  const accountMarginMode = String(
  account.marginMode || "ISOLATED"
).trim().toUpperCase();

if (!["CROSS", "ISOLATED"].includes(accountMarginMode)) {
  throw new Error("Invalid account margin mode");
}

if (marginMode !== accountMarginMode) {
  throw new Error(
    `Position margin mode must match account margin mode: ${accountMarginMode}`
  );
}

marginMode = accountMarginMode;

  const positionMode = String(
    account.positionMode || "ONE_WAY"
  ).toUpperCase();

  if (!["ONE_WAY", "HEDGE"].includes(positionMode)) {
    throw new Error(`Invalid position mode: ${positionMode}`);
  }

  // ------------------------------------------------
  // Hedge Mode validation
  // ------------------------------------------------

  if (
    positionMode === "HEDGE" &&
    !["LONG", "SHORT"].includes(positionSide)
  ) {
    throw new Error(
      "Hedge Mode requires positionSide LONG or SHORT"
    );
  }

  // ------------------------------------------------
  // Find existing positions
  // ------------------------------------------------

  const where = {
    accountId,
    symbol,
    status: "OPEN",
  };

  if (positionMode === "HEDGE") {
    where.side = positionSide;
  }

  const positions = await TradingPosition.findAll({
    where,
    order: [["id", "ASC"]],
    transaction,
    lock: transaction.LOCK.UPDATE,
  });

  if (positions.length > 1) {
    throw new Error(
      `Duplicate OPEN positions found for ${symbol}. Reconciliation required.`
    );
  }

  const position = positions[0] || null;

  if (position && !["LONG", "SHORT"].includes(position.side)) {
  throw new Error(
    `Invalid existing position side: ${position.side}`
  );
}

  // ------------------------------------------------
  // Determine target position side
  // ------------------------------------------------

  const targetSide =
    positionMode === "HEDGE"
      ? positionSide
      : position
        ? position.side
        : orderSide === "BUY"
          ? "LONG"
          : "SHORT";

  const openingSide = getOpeningSide(targetSide);

  const isOpeningOrder = orderSide === openingSide;

  // ------------------------------------------------
  // No existing position
  // ------------------------------------------------

  if (!position) {
    if (reduceOnly || !isOpeningOrder) {
      throw new Error(
        `No OPEN ${targetSide} position exists to reduce`
      );
    }

    validatePositionTpSl({
  side: targetSide,
  entryPrice: price,
  currentPrice: markPrice,
  takeProfit,
  stopLoss,
});

    const newPosition = await createPosition({
      accountId,
      symbol,
      side: targetSide,
      quantity,
      price,
      markPrice,
      leverage,
      marginMode,
       takeProfit,
  stopLoss,
      transaction,
    });

    return {
      action: "OPENED",
      position: newPosition,
      closedPosition: null,
      realizedPnl: 0,
      releasedMargin: 0,
      additionalMargin: round(toNumber(newPosition.margin)),
  netMarginChange: round(toNumber(newPosition.margin)),
      fillSegments: [
        {
          positionId: newPosition.id,
          quantity,
          realizedPnl: 0,
          action: "OPEN",
        },
      ],
    };
  }

  // ------------------------------------------------
  // Validate existing position data
  // ------------------------------------------------

 const oldQuantity = round(toNumber(position.quantity));
const oldEntryPrice = toNumber(position.entryPrice);
const oldMargin = toNumber(position.margin);
const oldRealizedPnl = toNumber(position.realizedPnl);
const oldLeverage = toNumber(position.leverage);
const oldMarginMode = String(position.marginMode || "").trim().toUpperCase();

if (
  !Number.isFinite(oldQuantity) ||
  oldQuantity <= 0 ||
  !Number.isFinite(oldEntryPrice) ||
  oldEntryPrice <= 0 ||
  !Number.isFinite(oldMargin) ||
  oldMargin < 0 ||
  !Number.isFinite(oldRealizedPnl) ||
  !Number.isInteger(oldLeverage) ||
  oldLeverage < 1 ||
  !["ISOLATED", "CROSS"].includes(oldMarginMode)
) {
  throw new Error(
    `Invalid position data: ${position.id}`
  );
}
  // ------------------------------------------------
  // Same-side order: increase position
  // ------------------------------------------------

  if (isOpeningOrder) {
    if (reduceOnly) {
      throw new Error(
        "Reduce-only order cannot increase a position"
      );
    }

    if (
  oldLeverage !== leverage ||
  oldMarginMode !== marginMode
) {
      throw new Error(
        "Leverage or margin mode does not match existing position"
      );
    }

    const newQuantity = round(
      oldQuantity + quantity
    );

    const weightedEntryPrice =
      (
        oldQuantity * oldEntryPrice +
        quantity * price
      ) / newQuantity;

    const addedMargin = calculateMargin(
      calculateNotional(quantity, price),
      leverage
    );
const effectiveTakeProfit =
  takeProfit !== undefined
    ? takeProfit
    : position.takeProfit;

const effectiveStopLoss =
  stopLoss !== undefined
    ? stopLoss
    : position.stopLoss;

validatePositionTpSl({
  side: targetSide,
  entryPrice: round(weightedEntryPrice),
  currentPrice: markPrice,
  takeProfit: effectiveTakeProfit,
  stopLoss: effectiveStopLoss,
});

    await position.update(
      {
        quantity: newQuantity,
        entryPrice: round(weightedEntryPrice),
        markPrice: round(markPrice),
        margin: round(oldMargin + addedMargin),
        ...(takeProfit !== undefined ? { takeProfit } : {}),
...(stopLoss !== undefined ? { stopLoss } : {}),
      },
      { transaction }
    );

    // Recalculate ISOLATED liquidation price after position increase.
if (position.marginMode === "ISOLATED") {
  const riskSnapshot = await calculatePositionRiskSnapshot({
    position,
    markPrice: round(markPrice),
    transaction,
  });

  await position.update(
    {
      liquidationPrice: riskSnapshot.liquidationPrice ?? null,
    },
    { transaction }
  );
}

    return {
      action: "INCREASED",
      position,
      closedPosition: null,
      realizedPnl: 0,
      releasedMargin: 0,
      additionalMargin: round(addedMargin),
      netMarginChange: round(addedMargin),
      fillSegments: [
        {
          positionId: position.id,
          quantity,
          realizedPnl: 0,
          action: "OPEN",
        },
      ],
    };
  }

  // ------------------------------------------------
  // Opposite-side order: reduce / close / reverse
  // ------------------------------------------------

  // Hedge Mode never permits automatic reversal.
  if (
    positionMode === "HEDGE" &&
    quantity > oldQuantity
  ) {
    throw new Error(
      "Hedge closing quantity cannot exceed selected position quantity"
    );
  }

  // Reduce-only must never exceed existing quantity.
  // Validate BEFORE modifying the position.
  if (
    reduceOnly &&
    quantity > oldQuantity
  ) {
    throw new Error(
      "Reduce-only quantity cannot exceed existing position quantity"
    );
  }

  const closingQuantity = Math.min(
    quantity,
    oldQuantity
  );

  const remainingQuantity = round(
    oldQuantity - closingQuantity 
  );

  const releasedMargin = calculateReleasedMargin({
    oldMargin,
    closeQuantity: closingQuantity,
    oldQuantity, 
  }); 

  const realizedPnl = calculateRealizedPnl({
    side: position.side,
    entryPrice: oldEntryPrice,
    exitPrice: price,
    quantity: closingQuantity,
  });

  const updatedRealizedPnl = round(
    oldRealizedPnl + realizedPnl
  );

  // ------------------------------------------------
  // Partial close
  // ------------------------------------------------

  if (remainingQuantity > 0) {
    await position.update(
      {
        quantity: remainingQuantity,
        margin: round(oldMargin - releasedMargin),
        markPrice: round(markPrice),
        realizedPnl: updatedRealizedPnl,
      },
      { transaction }
    );

    // Recalculate ISOLATED liquidation price after partial close.
if (position.marginMode === "ISOLATED") {
  const riskSnapshot = await calculatePositionRiskSnapshot({
    position,
    markPrice: round(markPrice),
    transaction,
  });

  await position.update(
    {
      liquidationPrice: riskSnapshot.liquidationPrice ?? null,
    },
    { transaction }
  );
}

    return {
      action: "REDUCED",
      position,
      closedPosition: null,
      realizedPnl,
      releasedMargin,
      additionalMargin: 0,
      netMarginChange: round(-releasedMargin),
      fillSegments: [
        {
          positionId: position.id,
          quantity: closingQuantity,
          realizedPnl,
          action: "CLOSE",
        },
      ],
    };
  }
  

    // ------------------------------------------------
  // One-Way Mode: validate reverse BEFORE closing
  // ------------------------------------------------

  const reverseQuantity = round(
    quantity - oldQuantity
  );

  let reverseSide = null;

  if (
    positionMode === "ONE_WAY" &&
    reverseQuantity > 0
  ) {
    if (reduceOnly) {
      throw new Error(
        "Reduce-only order cannot reverse a position"
      );
    }

    reverseSide =
      position.side === "LONG"
        ? "SHORT"
        : "LONG";

    validatePositionTpSl({
      side: reverseSide,
      entryPrice: price,
      currentPrice: markPrice,
      takeProfit,
      stopLoss,
    });
  }

  // ------------------------------------------------
  // Full close
  // ------------------------------------------------

  await position.update(
    {
      quantity: 0,
      margin: 0,
      markPrice: round(markPrice),
      realizedPnl: updatedRealizedPnl,
      status: "CLOSED",
    },
    { transaction }
  );

    const cancelledOrders = await cancelPendingReduceOnlyOrders({
    accountId,
    symbol,
    positionSide: position.side,
    positionMode,
    transaction,
    excludeOrderId,
  });

  // ------------------------------------------------
  // Hedge Mode: close selected side only
  // ------------------------------------------------

  if (positionMode === "HEDGE") {
    return {
      action: "CLOSED",
      position,
      closedPosition: position,
      realizedPnl,
      releasedMargin,
      additionalMargin: 0,
      netMarginChange: round(-releasedMargin),
      cancelledOrders,
      fillSegments: [
        {
          positionId: position.id,
          quantity: closingQuantity,
          realizedPnl,
          action: "CLOSE",
        },
      ],
    };
  }

  // ------------------------------------------------
  // One-Way Mode: reverse excess quantity
  // ------------------------------------------------

  if (reverseQuantity > 0) {

    const reversedPosition = await createPosition({
      accountId,
      symbol,
      side: reverseSide,
      quantity: reverseQuantity,
      price,
      markPrice,
      leverage,
      marginMode,
      takeProfit,
  stopLoss,
      transaction,
    });

    return {
      action: "REVERSED",
      position: reversedPosition,
      closedPosition: position,
      realizedPnl,
      releasedMargin,
      additionalMargin: round(toNumber(reversedPosition.margin)),
      netMarginChange: round(
  toNumber(reversedPosition.margin) - releasedMargin),
  cancelledOrders,
      fillSegments: [
        {
          positionId: position.id,
          quantity: closingQuantity,
          realizedPnl,
          action: "CLOSE",
        },
        {
          positionId: reversedPosition.id,
          quantity: reverseQuantity,
          realizedPnl: 0,
          action: "OPEN",
        },
      ],
    };
  }

  // ------------------------------------------------
  // Normal full close
  // ------------------------------------------------

  return {
    action: "CLOSED",
    position,
    closedPosition: position,
    realizedPnl,
    releasedMargin,
     additionalMargin: 0,
  netMarginChange: round(-releasedMargin),
  cancelledOrders,
    fillSegments: [
      {
        positionId: position.id,
        quantity: closingQuantity,
        realizedPnl,
        action: "CLOSE",
      },
    ],
  };
}; 



// --------------------------------------------------
// Explicit HEDGE Reverse
// --------------------------------------------------

const reverseHedgePosition = async ({
  accountId,
  symbol,
  positionSide,
  price,
  markPrice = null,
    takeProfit = undefined,
  stopLoss = undefined,
  transaction,
}) => {
  if (!transaction) {
    throw new Error("Database transaction is required");
  }

  // Normalize inputs.
  accountId = String(accountId || "").trim();
  symbol = String(symbol || "").trim().toUpperCase();
positionSide = positionSide
  ? String(positionSide).trim().toUpperCase()
  : null;

  price = toNumber(price);
  markPrice = markPrice == null ? price : toNumber(markPrice);

  const normalizeOptionalPrice = (value) => {
  if (value === undefined) return undefined;

  if (
    value === null ||
    (typeof value === "string" && value.trim() === "")
  ) {
    return null;
  }

  const parsed = toNumber(value);

  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error("Invalid TP/SL price");
  }

  return parsed;
};

takeProfit = normalizeOptionalPrice(takeProfit);
stopLoss = normalizeOptionalPrice(stopLoss);

  // Validate inputs.
  if (!accountId || !symbol) {
    throw new Error("Account ID and symbol are required");
  }

 if (
  positionSide != null &&
  !["LONG", "SHORT"].includes(positionSide)
) {
  throw new Error("positionSide must be LONG or SHORT");
}

  if (!Number.isFinite(price) || price <= 0) {
    throw new Error("Invalid execution price");
  }

  if (!Number.isFinite(markPrice) || markPrice <= 0) {
    throw new Error("Invalid mark price");
  }

  // Lock account first. All position operations must follow
  // the same account-first locking order.
  const account = await TradingAccount.findOne({
    where: { accountId },
    transaction,
    lock: transaction.LOCK.UPDATE,
  });

  if (!account) {
    throw new Error("Trading account not found");
  }

  const accountMarginMode = String(
  account.marginMode || "ISOLATED"
).trim().toUpperCase();

if (!["CROSS", "ISOLATED"].includes(accountMarginMode)) {
  throw new Error("Invalid account margin mode");
}

  const positionMode = String(
    account.positionMode || "ONE_WAY"
  ).toUpperCase();

 if (!["HEDGE", "ONE_WAY"].includes(positionMode)) {
  throw new Error(`Invalid position mode: ${positionMode}`);
}

  // Lock all OPEN positions for this account and symbol.
  const positions = await TradingPosition.findAll({
    where: {
      accountId,
      symbol,
      status: "OPEN",
    },
    order: [["id", "ASC"]],
    transaction,
    lock: transaction.LOCK.UPDATE,
  });

  let selectedPosition;
let oppositePosition = null;
let oppositeSide;

// ---------------------------------------------
// HEDGE MODE
// ---------------------------------------------

if (positionMode === "HEDGE") {
  const selectedPositions = positions.filter(
    (p) => p.side === positionSide
  );

  oppositeSide =
    positionSide === "LONG" ? "SHORT" : "LONG";

  const oppositePositions = positions.filter(
    (p) => p.side === oppositeSide
  );

  if (selectedPositions.length !== 1) {
    throw new Error(
      selectedPositions.length === 0
        ? `No OPEN ${positionSide} position exists to reverse`
        : `Duplicate OPEN ${positionSide} positions found`
    );
  }

  if (oppositePositions.length > 1) {
    throw new Error(
      `Duplicate OPEN ${oppositeSide} positions found`
    );
  }

  selectedPosition = selectedPositions[0];
  oppositePosition = oppositePositions[0] || null;
}

// ---------------------------------------------
// ONE-WAY MODE
// ---------------------------------------------

else {
  if (positions.length !== 1) {
    throw new Error(
      positions.length === 0
        ? "No OPEN position exists to reverse"
        : "Multiple OPEN positions found in ONE_WAY mode"
    );
  }

  selectedPosition = positions[0];

  oppositeSide =
    selectedPosition.side === "LONG"
      ? "SHORT"
      : "LONG";
}
  
  const quantity = round(toNumber(selectedPosition.quantity));
  const entryPrice = toNumber(selectedPosition.entryPrice);
  const oldMargin = toNumber(selectedPosition.margin);
  const oldRealizedPnl = toNumber(selectedPosition.realizedPnl);
  const leverage = toNumber(selectedPosition.leverage);
const marginMode = String(
  selectedPosition.marginMode || ""
).trim().toUpperCase();

if (marginMode !== accountMarginMode) {
  throw new Error(
    `Position margin mode does not match account margin mode: ${accountMarginMode}`
  );
}

  if (
    !Number.isFinite(quantity) ||
    quantity <= 0 ||
    !Number.isFinite(entryPrice) ||
    entryPrice <= 0 ||
    !Number.isFinite(oldMargin) ||
    oldMargin < 0 ||
    !Number.isFinite(oldRealizedPnl) ||
!Number.isInteger(leverage) ||
leverage < 1 ||
!["ISOLATED", "CROSS"].includes(marginMode)
  ) {
    throw new Error("Invalid selected position data");
  }

  // If the opposite position exists, its leverage and margin
  // mode must match before combining the positions.
  if (oppositePosition) {
    if (
   toNumber(oppositePosition.leverage) !== leverage ||
String(oppositePosition.marginMode || "").trim().toUpperCase() !== marginMode
    ) {
      throw new Error(
        "Cannot reverse: opposite position has a different leverage or margin mode"
      );
    }

    const oppositeQuantity = toNumber(oppositePosition.quantity);
    const oppositeEntryPrice = toNumber(oppositePosition.entryPrice);
    const oppositeMargin = toNumber(oppositePosition.margin);

    if (
      !Number.isFinite(oppositeQuantity) ||
      oppositeQuantity <= 0 ||
      !Number.isFinite(oppositeEntryPrice) ||
      oppositeEntryPrice <= 0 ||
      !Number.isFinite(oppositeMargin) ||
      oppositeMargin < 0
    ) {
      throw new Error("Invalid opposite position data");
    }
  }

  // Calculate the selected position's realized PnL.
  const realizedPnl = round(
    calculateRealizedPnl({
      side: selectedPosition.side,
      entryPrice,
      exitPrice: price,
      quantity,
    })
  );

  const releasedMargin = round(
    calculateReleasedMargin({
      oldMargin,
      closeQuantity: quantity,
      oldQuantity: quantity,
    })
  );

  // Calculate the margin required for the reversed quantity.
  const additionalMargin = round(
    calculateMargin(
      calculateNotional(quantity, price),
      leverage
    )
  );



  // --------------------------------------------------
  // Validate reverse position BEFORE modifying anything
  // --------------------------------------------------

  let reversedPosition;
  let oppositeUpdate = null;

  if (oppositePosition) {
    // Calculate the updated opposite position.
    const oldOppositeQuantity = toNumber(oppositePosition.quantity);
    const oldOppositeEntryPrice = toNumber(oppositePosition.entryPrice);
    const oldOppositeMargin = toNumber(oppositePosition.margin);

    const newQuantity = round(
      oldOppositeQuantity + quantity
    );

    const weightedEntryPrice = (
      oldOppositeQuantity * oldOppositeEntryPrice +
      quantity * price
    ) / newQuantity;

    const effectiveTakeProfit =
      takeProfit !== undefined
        ? takeProfit
        : oppositePosition.takeProfit;

    const effectiveStopLoss =
      stopLoss !== undefined
        ? stopLoss
        : oppositePosition.stopLoss;

    // Validate before closing the selected position.
    validatePositionTpSl({
      side: oppositeSide,
      entryPrice: round(weightedEntryPrice),
      currentPrice: markPrice,
      takeProfit: effectiveTakeProfit,
      stopLoss: effectiveStopLoss,
    });

    oppositeUpdate = {
      quantity: newQuantity,
      entryPrice: round(weightedEntryPrice),
      markPrice: round(markPrice),
      margin: round(oldOppositeMargin + additionalMargin),
      ...(takeProfit !== undefined ? { takeProfit } : {}),
      ...(stopLoss !== undefined ? { stopLoss } : {}),
    };
  } else {
    // Validate the new opposite position before closing.
    validatePositionTpSl({
      side: oppositeSide,
      entryPrice: price,
      currentPrice: markPrice,
      takeProfit,
      stopLoss,
    });
  }

  // --------------------------------------------------
  // All validations passed. Now modify positions.
  // --------------------------------------------------

  await selectedPosition.update(
    {
      quantity: 0,
      margin: 0,
      markPrice: round(markPrice),
      realizedPnl: round(oldRealizedPnl + realizedPnl),
      status: "CLOSED",
    },
    { transaction }
  );

  const cancelledOrders = await cancelPendingReduceOnlyOrders({
  accountId,
  symbol,
  positionSide: selectedPosition.side,
  positionMode,
  transaction,
});

 if (oppositePosition) {
  await oppositePosition.update(
    oppositeUpdate,
    { transaction }
  );

  // Recalculate ISOLATED liquidation price after reverse increase.
  if (oppositePosition.marginMode === "ISOLATED") {
    const riskSnapshot = await calculatePositionRiskSnapshot({
      position: oppositePosition,
      markPrice: round(markPrice),
      transaction,
    });

    await oppositePosition.update(
      {
        liquidationPrice: riskSnapshot.liquidationPrice ?? null,
      },
      { transaction }
    );
  }

  reversedPosition = oppositePosition;
} else {
    // Create a new opposite position.
    reversedPosition = await createPosition({
      accountId,
      symbol,
      side: oppositeSide,
      quantity,
      price,
      markPrice,
      leverage,
      marginMode,
      takeProfit,
      stopLoss,
      transaction,
    });
  }


  

  return {
    action: positionMode === "HEDGE"
  ? "HEDGE_REVERSED"
  : "REVERSED",
    position: reversedPosition,
    closedPosition: selectedPosition,
    realizedPnl,
    releasedMargin,
    additionalMargin,
    netMarginChange: round(additionalMargin - releasedMargin),
    cancelledOrders,
    fillSegments: [
      {
        positionId: selectedPosition.id,
        quantity,
        realizedPnl,
        action: "CLOSE",
      },
      {
        positionId: reversedPosition.id,
        quantity,
        realizedPnl: 0,
        action: "OPEN",
      },
    ],
  };
};

module.exports = {
  applyPositionFill,
  reverseHedgePosition,
};


