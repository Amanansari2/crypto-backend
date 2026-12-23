const crypto = require("crypto");
const { sendToAccount } = require(
  "../../../../websocket/trading_client_ws.service"
);

  const { syncLimitOrderSymbol } = require(
    "../limit/limit_order_execution.service"
  );
const {
    TradingAccount,
    TradingOrder,
    TradingOrderFill,
    TradingPosition,
    TradingTransaction,
    TradingIdempotency 
  } = require("../../../../models/trading");
 
  const {
  registerTpSlSymbol,
  releaseTpSlSymbolIfUnused,
} = require("../../risk/protection/tp_sl_execution.service"); 

  const {
  applyPositionFill,
  reverseHedgePosition,
} = require("../../positions/position_engine.service");

const SymbolLeverageLimit = require(
  "../../../../models/binance/symbol_leverage_limit_model"
);
  
  const BinancePair = require("../../../../models/binance/binance_pair_model");
  const marketStream = require("../../../../websocket/binance_market_stream.service");
  const sequelize = require("../../../../config/db");

  const {
  round,
  toNumber,
  calculateNotional,
  calculateMargin,
  calculateFee,
  calculateUnrealizedPnl,
} = require("../../calculations/trading_calculation.service");
  
  // Default Futures taker fee.
  // Keep this configurable through .env.
  const FEE_RATE = Number(
    process.env.TRADING_FEE_RATE || 0.0004
  );

  if (!Number.isFinite(FEE_RATE) || FEE_RATE < 0) {
  throw new Error("Invalid TRADING_FEE_RATE configuration");
}



const reserveMarketIdempotency = async ({
  accountId,
  idempotencyKey,
  requestHash,
}) => {
  try {
    const record = await TradingIdempotency.create({
      accountId,
      idempotencyKey,
      requestHash,
      status: "PENDING",
    });

    return {
      owner: true,
      record,
    };
  } catch (error) {
    if (
      error.name !== "SequelizeUniqueConstraintError" &&
      error.original?.code !== "ER_DUP_ENTRY"
    ) {
      throw error;
    }
  }

  // Existing key: lock its row so only one retry can claim it.
  const retryTransaction = await sequelize.transaction();

  try {
    const existing = await TradingIdempotency.findOne({
      where: {
        accountId,
        idempotencyKey,
      },
      transaction: retryTransaction,
      lock: retryTransaction.LOCK.UPDATE,
    });

    if (!existing) {
      throw new Error("Unable to retrieve idempotency record");
    }

    if (existing.requestHash !== requestHash) {
      throw new Error(
        "Idempotency key already used with a different order request"
      );
    }

    if (existing.status === "COMPLETED") {
      const response = existing.response
        ? JSON.parse(existing.response)
        : null;

      await retryTransaction.rollback();

      return {
        owner: false,
        response,
      };
    }

    if (existing.status === "PENDING") {
      throw new Error(
        "This market order request is already being processed"
      );
    }

    if (existing.status === "FAILED") {
      await existing.update(
        {
          status: "PENDING",
          response: null,
          errorMessage: null,
        },
        { transaction: retryTransaction }
      );

      await retryTransaction.commit();

      return {
        owner: true,
        record: existing,
      };
    }

    throw new Error("Invalid idempotency record status");
  } catch (error) {
    if (!retryTransaction.finished) {
      await retryTransaction.rollback();
    }

    throw error;
  }
};



  
  
  
  // --------------------------------------------------
  // Place Market Order
  // --------------------------------------------------
  
  const placeMarketOrder = async ({
    accountId,
    symbol,
    side,
    quantity,
    leverage = 1,
    marginMode = "ISOLATED",
    reduceOnly = false,
    positionSide = null,
    reversePosition = false,
    tradeId = null,
    takeProfit = undefined,
    stopLoss = undefined,
      idempotencyKey,

  }) => {


    const transaction = await sequelize.transaction();
    let positionSymbolAcquired = false;
let idempotencyReservation = null;
let ownsIdempotencyReservation = false;
let commitAttempted = false;
let rollbackSucceeded = false;
  
    try {
      // ----------------------------------------------
      // Normalize input
      // ----------------------------------------------
  
    if (
  accountId === undefined ||
  accountId === null ||
  String(accountId).trim() === ""
) {
  throw new Error("Account ID is required");
}

if (
  symbol === undefined ||
  symbol === null ||
  String(symbol).trim() === ""
) {
  throw new Error("Symbol is required");
}

accountId = String(accountId).trim();
symbol = String(symbol).trim().toUpperCase();
side = String(side).trim().toUpperCase();
marginMode = String(marginMode).trim().toUpperCase();

if (
  typeof idempotencyKey !== "string" ||
  !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
    idempotencyKey.trim()
  )
) {
  throw new Error("A valid UUID v4 idempotency key is required");
}

idempotencyKey = idempotencyKey.trim().toLowerCase();
  
      quantity = toNumber(quantity);
      leverage = toNumber(leverage);
      if (typeof reduceOnly !== "boolean") {
  throw new Error("reduceOnly must be a boolean");
}


if (typeof reversePosition !== "boolean") {
  throw new Error("reversePosition must be a boolean");
}

if (reversePosition && reduceOnly) {
  throw new Error("Reverse position cannot be reduceOnly");
}


positionSide = positionSide
  ? String(positionSide).trim().toUpperCase()
  : null;
  
      // ----------------------------------------------
      // Validate
      // ----------------------------------------------
  
      if (!accountId) {
        throw new Error("Account ID is required");
      }
  
      if (!symbol) {
        throw new Error("Symbol is required");
      }
  
      if (!["BUY", "SELL"].includes(side)) {
        throw new Error("Side must be BUY or SELL");
      }
  
      if (!Number.isFinite(quantity) || quantity <= 0) {
        throw new Error("Quantity must be greater than 0");
      }
  
      if (
  !Number.isInteger(leverage) ||
  leverage < 1
) {
  throw new Error(
    "Leverage must be a positive integer"
  );
}
  
      if (
        !["ISOLATED", "CROSS"].includes(marginMode)
      ) {
        throw new Error(
          "Margin mode must be ISOLATED or CROSS"
        );
      }
  
      // ----------------------------------------------
      // Check Futures pair
      // ----------------------------------------------
  
      const pair = await BinancePair.findOne({
        where: {
          symbol,
        },
        transaction,
      });
  
      if (!pair) {
        throw new Error(
          `${symbol} is not an active Futures pair`
        );
      }

      // ----------------------------------------------
// Validate symbol maximum leverage from database
// ----------------------------------------------

const leverageLimit = await SymbolLeverageLimit.findOne({
  where: { symbol },
  attributes: ["maxLeverage"],
  transaction,
});

if (!leverageLimit) {
  throw new Error(
    `Leverage limit not found for ${symbol}`
  );
}

const maxLeverage = Number(leverageLimit.maxLeverage);

if (
  !Number.isInteger(maxLeverage) ||
  maxLeverage < 1
) {
  throw new Error(
    `Invalid leverage configuration for ${symbol}`
  );
}

if (leverage > maxLeverage) {
  throw new Error(
    `Maximum leverage for ${symbol} is ${maxLeverage}x`
  );
}
  
      // ----------------------------------------------
      // Get account
      // ----------------------------------------------
  
      const account =
        await TradingAccount.findOne({
          where: {
            accountId,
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
  
      if (account.currency !== "USDT") {
        throw new Error(
          "Trading account must use USDT"
        );
      }

      const accountMarginMode = String(
  account.marginMode || "ISOLATED"
).trim().toUpperCase();

if (!["CROSS", "ISOLATED"].includes(accountMarginMode)) {
  throw new Error("Invalid account margin mode");
}

if (marginMode !== accountMarginMode) {
  throw new Error(
    `Order margin mode must match account margin mode: ${accountMarginMode}`
  );
}

marginMode = accountMarginMode;

      const positionMode = String(
  account.positionMode || "ONE_WAY"
).toUpperCase();

if (!["ONE_WAY", "HEDGE"].includes(positionMode)) {
  throw new Error(`Invalid position mode: ${positionMode}`);
}

if (positionMode === "HEDGE") {
  if (!["LONG", "SHORT"].includes(positionSide)) {
    throw new Error(
      "Hedge Mode requires positionSide LONG or SHORT"
    );
  }
} else {
  positionSide = null;
}

// ----------------------------------------------
// Normalize TP / SL
// ----------------------------------------------

const normalizeOptionalPrice = (value, fieldName) => {
  if (value === undefined) return undefined;

  if (value === null || (typeof value === "string" && value.trim() === "")) {
    return null;
  }

  const parsed = toNumber(value);

  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`Invalid ${fieldName} price`);
  }

  return parsed;
};

takeProfit = normalizeOptionalPrice(takeProfit, "take profit");
stopLoss = normalizeOptionalPrice(stopLoss, "stop loss");

// Generate a fingerprint for this order request.
const requestPayload = {
  accountId,
  symbol,
  side,
  quantity,
  leverage,
  marginMode,
  reduceOnly,
  positionSide,
  reversePosition,
  takeProfit: takeProfit ?? null,
  stopLoss: stopLoss ?? null,
};

const requestFingerprint = crypto
  .createHash("sha256")
  .update(JSON.stringify(requestPayload))
  .digest("hex");


const reservation = await reserveMarketIdempotency({
  accountId,
  idempotencyKey,
  requestHash: requestFingerprint,
});

if (!reservation.owner) {
  if (reservation.response) {
    await transaction.rollback();
    return reservation.response;
  }

  throw new Error(
    "Completed order response is unavailable"
  );
}

idempotencyReservation = reservation.record;
ownsIdempotencyReservation = true;



  // ----------------------------------------------
// Check existing idempotent order
// ----------------------------------------------

const existingOrder = await TradingOrder.findOne({
  where: {
    accountId,
    idempotencyKey,
  },
  transaction,
});

if (existingOrder) {
  let savedRecord;

  try {
    savedRecord = JSON.parse(existingOrder.idempotencyResponse);
  } catch {
    throw new Error(
      "Previous order response is unavailable. Do not retry with a new key."
    );
  }

  if (savedRecord.requestFingerprint !== requestFingerprint) {
    throw new Error(
      "Idempotency key already used with a different order request"
    );
  }

  if (!savedRecord.response) {
    throw new Error(
      "Previous order response is unavailable. Do not retry with a new key."
    );
  }
await idempotencyReservation.update(
  {
    status: "COMPLETED",
    response: JSON.stringify(savedRecord.response),
    errorMessage: null,
  },
  { transaction }
);

commitAttempted = true;
await transaction.commit();

return savedRecord.response;
}

// ----------------------------------------------
// Validate explicit reverse position
// ----------------------------------------------

if (reversePosition) {
  if (positionMode === "HEDGE") {
    if (
      (positionSide === "LONG" && side !== "SELL") ||
      (positionSide === "SHORT" && side !== "BUY")
    ) {
      throw new Error(
        "Invalid order side for reverse position"
      );
    }
  }
}
  
      // ----------------------------------------------
      // Get live market data
      // ----------------------------------------------
      positionSymbolAcquired =
  marketStream.requireSymbol(symbol, "position");

if (!positionSymbolAcquired) {
  throw new Error(
    `Unable to acquire market data for ${symbol}`
  );
}

try {
  await marketStream.waitForMarketData(symbol);
} catch (error) {
   marketStream.releaseSymbol(symbol, "position");
  positionSymbolAcquired = false;
  throw error;
}

      const marketData =
        marketStream.getMarketData(symbol);

        console.log("🔎 MARKET EXECUTION PRICE CHECK:", {
            symbol,
            marketData,
            price: marketStream.getPrice(symbol),
            fresh: marketStream.isPriceFresh(symbol),
          });
  
      if (!marketData) {
        throw new Error(
          `Live market data unavailable for ${symbol}`
        );
      }
  
      if (!marketStream.isPriceFresh(symbol)) {
        throw new Error(
          `Market data for ${symbol} is stale`
        );
      }
  
      // ----------------------------------------------
      // Execution price
      //
      // BUY  -> Ask
      // SELL -> Bid
      // ----------------------------------------------
  
      const executionPrice =
        side === "BUY"
          ? toNumber(marketData.askPrice)
          : toNumber(marketData.bidPrice);
  
      const markPrice =
        toNumber(marketData.markPrice);
  
      if (
        !Number.isFinite(executionPrice) ||
        executionPrice <= 0
      ) {
        throw new Error(
          `Invalid execution price for ${symbol}`
        );
      }
  
      if (
        !Number.isFinite(markPrice) ||
        markPrice <= 0
      ) {
        throw new Error(
          `Invalid mark price for ${symbol}`
        );
      }



  
// ----------------------------------------------
// Validate reverse target position
// ----------------------------------------------

if (reversePosition) {
  const reverseTargets = await TradingPosition.findAll({
    where: {
      accountId,
      symbol,
      status: "OPEN",
      ...(positionMode === "HEDGE"
        ? { side: positionSide }
        : {}),
    },
    transaction,
    lock: transaction.LOCK.UPDATE,
  });

  if (reverseTargets.length !== 1) {
    throw new Error(
      reverseTargets.length === 0
        ? "No OPEN position found to reverse"
        : "Multiple OPEN positions found to reverse"
    );
  }

  const targetPosition = reverseTargets[0];

  // Validate reverse direction.
  const expectedOrderSide =
    targetPosition.side === "LONG" ? "SELL" : "BUY";

  if (side !== expectedOrderSide) {
    throw new Error("Invalid order side for reverse position");
  }

  const existingQuantity = toNumber(targetPosition.quantity);

  if (
    !Number.isFinite(existingQuantity) ||
    existingQuantity <= 0
  ) {
    throw new Error("Invalid existing position quantity");
  }

  if (Math.abs(quantity - existingQuantity) > 0.00000001) {
    throw new Error(
      `Reverse quantity must equal the full open position quantity: ${existingQuantity}`
    );
  }

  const existingLeverage = toNumber(targetPosition.leverage);

  const existingMarginMode = String(
    targetPosition.marginMode || "ISOLATED"
  ).toUpperCase();

  if (leverage !== existingLeverage) {
    throw new Error(
      `Reverse leverage must match existing position leverage: ${existingLeverage}x`
    );
  }

  if (marginMode !== existingMarginMode) {
    throw new Error(
      `Reverse margin mode must match existing position margin mode: ${existingMarginMode}`
    );
  }
}
  
  
  
  
const notional = calculateNotional(quantity, executionPrice);
const margin = calculateMargin(notional, leverage);
const fee = calculateFee(notional, FEE_RATE);



    
      // ----------------------------------------------
      // Create order
      // ----------------------------------------------
      const newTradeId = crypto.randomUUID();
      const order =
        await TradingOrder.create(
          {
            tradeId: newTradeId,
            accountId,
            idempotencyKey,
            symbol,
            side,
            positionSide,
            orderType: "MARKET",
            quantity,
            price: executionPrice,
            triggerPrice: null,
            leverage,
            marginMode,
            reduceOnly,
            takeProfit,
            stopLoss,
            status: "FILLED",
            filledQuantity: quantity,
            averagePrice: executionPrice,
            fee,
          },
          {
            transaction,
          }
        );
  
     
  
      // ----------------------------------------------
      // Find same-side position
      // ----------------------------------------------
  
    
  const positionResult = reversePosition
  ? await reverseHedgePosition({
      accountId,
      symbol,
      positionSide,
      price: executionPrice,
      markPrice,
      takeProfit,
      stopLoss,
      transaction,
    })
  : await applyPositionFill({
      accountId,
      symbol,
      orderSide: side,
      quantity,
      price: executionPrice,
      markPrice,
      leverage,
      marginMode,
      positionSide,
      reduceOnly,
      takeProfit,
      stopLoss,
      transaction,
    });

const position = positionResult?.position;

if (
  !positionResult ||
  ![
    "OPENED",
    "INCREASED",
    "REDUCED",
    "CLOSED",
    "REVERSED",
    "HEDGE_REVERSED",
  ].includes(positionResult.action) ||
  !position ||
  !position.id
) {
  throw new Error("Invalid position engine result");
}

// ----------------------------------------------
// Validate position fill segments
// ----------------------------------------------

if (
  !Array.isArray(positionResult.fillSegments) ||
  positionResult.fillSegments.length === 0
) {
  throw new Error("Invalid position fill segments");
}

let totalFillQuantity = 0;

for (const segment of positionResult.fillSegments) {
  const fillQuantity = toNumber(segment.quantity);
  const fillRealizedPnl = toNumber(segment.realizedPnl);

  if (
  !Number.isFinite(fillQuantity) ||
  fillQuantity <= 0 ||
  !Number.isFinite(fillRealizedPnl) ||
  !segment.positionId ||
  !["OPEN", "CLOSE"].includes(segment.action)
) {
  throw new Error("Invalid position fill segment data");
}

  totalFillQuantity += fillQuantity;
}

if (
  !Number.isFinite(totalFillQuantity) ||
  totalFillQuantity <= 0
) {
  throw new Error("Invalid total fill quantity");
}

if (reversePosition) {
  const closeSegments = positionResult.fillSegments.filter(
    (segment) => segment.action === "CLOSE"
  );

  const openSegments = positionResult.fillSegments.filter(
    (segment) => segment.action === "OPEN"
  );

  if (
    positionResult.fillSegments.length !== 2 ||
    closeSegments.length !== 1 ||
    openSegments.length !== 1
  ) {
    throw new Error("Invalid reverse position fill structure");
  }

  const closeQuantity = toNumber(closeSegments[0].quantity);
  const openQuantity = toNumber(openSegments[0].quantity);

  if (
    Math.abs(closeQuantity - quantity) > 0.00000001 ||
    Math.abs(openQuantity - quantity) > 0.00000001
  ) {
    throw new Error("Reverse fill quantities do not match order quantity");
  }
} else if (
  Math.abs(totalFillQuantity - quantity) > 0.00000001
) {
  throw new Error("Fill quantity does not match order quantity");
}



// ----------------------------------------------
// Validate position margin requirement
// ----------------------------------------------

const netMarginChange = round(
  toNumber(positionResult.netMarginChange)
);

if (!Number.isFinite(netMarginChange)) {
  throw new Error("Invalid position margin change");
}

const availableBalance = toNumber(account.availableBalance);

if (
  !Number.isFinite(availableBalance) ||
  availableBalance < 0
) {
  throw new Error("Invalid available balance");
}

if (
  netMarginChange > 0 &&
  availableBalance < netMarginChange
) {
  throw new Error(
    `Insufficient available balance. Required: ${netMarginChange} USDT, Available: ${round(availableBalance)} USDT`
  );
}


   // ----------------------------------------------
      // Create fill
      // ----------------------------------------------
  
    const fills = [];
let allocatedFee = 0;

for (let i = 0; i < positionResult.fillSegments.length; i++) {
  const segment = positionResult.fillSegments[i];

const segmentFee =
  i === positionResult.fillSegments.length - 1
    ? round(fee - allocatedFee)
    : round(
        fee * (toNumber(segment.quantity) / totalFillQuantity)
      );

  allocatedFee = round(allocatedFee + segmentFee);

  const fill = await TradingOrderFill.create(
    {
      orderId: order.id,
      accountId,
      positionId: segment.positionId,
      symbol,
      side,
      quantity: segment.quantity,
      price: executionPrice,
      fee: segmentFee,
      realizedPnl: segment.realizedPnl,
    },
    {
      transaction,
    }
  );

  fills.push(fill);
}
  
     // ----------------------------------------------
// Account update
// ----------------------------------------------

const oldBalance = toNumber(account.balance);
const oldAvailableBalance = toNumber(account.availableBalance);
const oldUsedMargin = toNumber(account.usedMargin);

if (
  !Number.isFinite(oldBalance) ||
  !Number.isFinite(oldAvailableBalance) ||
  !Number.isFinite(oldUsedMargin) ||
  oldUsedMargin < 0 ||
  !Number.isFinite(toNumber(account.totalFees)) ||
  toNumber(account.totalFees) < 0 ||
  !Number.isFinite(toNumber(account.realizedPnl))
) {
  throw new Error("Invalid trading account financial data");
}

// Calculate realized PnL from all fill segments
const realizedPnlFromFills = positionResult.fillSegments.reduce(
  (total, segment) => total + toNumber(segment.realizedPnl),
  0
);

// Fees are accumulated only; not deducted from balance
const newBalance = round(
  oldBalance + realizedPnlFromFills
);

const newAvailableBalance = round(
  oldAvailableBalance - netMarginChange + realizedPnlFromFills
);

const newUsedMargin = round(
  oldUsedMargin + netMarginChange
);

const newTotalFees = round(
  toNumber(account.totalFees) + fee
);

const newRealizedPnl = round(
  toNumber(account.realizedPnl) + realizedPnlFromFills
);

if (
  !Number.isFinite(newBalance) ||
  !Number.isFinite(newAvailableBalance) ||
  !Number.isFinite(newUsedMargin) ||
  !Number.isFinite(newTotalFees) ||
  !Number.isFinite(newRealizedPnl) ||
  newUsedMargin < 0 ||  
  newTotalFees < 0
) {
  throw new Error("Invalid account financial calculation");
}

await account.update(
  {
    balance: round(newBalance),
    availableBalance: newAvailableBalance,
    usedMargin: newUsedMargin,
    realizedPnl: newRealizedPnl,
    totalFees: newTotalFees,
  },
  {
    transaction,
  }
);
  
// ----------------------------------------------
// Margin transaction
// ----------------------------------------------

if (netMarginChange !== 0) {
  await TradingTransaction.create(
    {
      accountId,
      type: "MARGIN",
      amount: round(-netMarginChange),
      balanceBefore: round(oldBalance),
      balanceAfter: round(oldBalance),
      referenceType: "ORDER",
      referenceId: order.id,
      description:
        netMarginChange > 0
          ? `Margin reserved for ${side} ${quantity} ${symbol}`
          : `Margin released for ${side} ${quantity} ${symbol}`,
    },
    {
      transaction,
    }
  );
}
      
      // ----------------------------------------------
      // Fee transaction
      // ----------------------------------------------
  
      await TradingTransaction.create(
        {
          accountId,
          type: "FEE",
          amount:
            -round(fee),
          balanceBefore:
            round(oldBalance),
          balanceAfter:
            round(oldBalance),
          referenceType: "ORDER",
          referenceId: order.id,
          description:
            `Trading fee for ${symbol}`,
        },
        {
          transaction,
        }
      );

      if (realizedPnlFromFills !== 0) {
  await TradingTransaction.create(
    {
      accountId,
      type: "REALIZED_PNL",
      amount: round(realizedPnlFromFills),
      balanceBefore: round(oldBalance),
      balanceAfter: round(newBalance),
      referenceType: "ORDER",
      referenceId: order.id,
      description: `Realized PnL for ${symbol}`,
    },
    {
      transaction,
    }
  );
}

const responseUnrealizedPnl =
  position.status === "OPEN"
    ? calculateUnrealizedPnl({
        side: position.side,
        entryPrice: toNumber(position.entryPrice),
        markPrice,
        quantity: toNumber(position.quantity),
      })
    : 0;

 const response = {
        success: true,
  
        order: {
          id: order.id,
          tradeId: order.tradeId,
          accountId,
          symbol,
          side,
          positionSide,
          orderType: "MARKET",
          quantity,
          executionPrice,
          leverage,
          marginMode,
          margin:
            round(margin),
          notional:
            round(notional),
          fee:
            round(fee),
          status: "FILLED",
        },
  
       fills: fills.map((fill) => ({
  id: fill.id,
  quantity: round(toNumber(fill.quantity)),
  price: round(toNumber(fill.price)),
  fee: round(toNumber(fill.fee)),
  realizedPnl: round(toNumber(fill.realizedPnl)),
})),
  
        position: {
          id: position.id,
          tradeId: position.tradeId,
          symbol,
          side: position.side,
            takeProfit: position.takeProfit,
  stopLoss: position.stopLoss,
          quantity:
            round(
              toNumber( position.quantity )
            ),
          entryPrice:
            round(
              toNumber(position.entryPrice)
            ),
          markPrice,
          leverage,
          margin:
            round(
              toNumber(position.margin)
            ),
          unrealizedPnl: round(responseUnrealizedPnl),
          realizedPnl:
            round(
              toNumber(position.realizedPnl)
            ),
          status: position.status,
        },
  
        account: {
          accountId,
          balance: round(newBalance),
          availableBalance: round( newAvailableBalance),
          usedMargin: round(newUsedMargin),
          realizedPnl: round(newRealizedPnl),
          totalFees: round(newTotalFees),
        },
      };


      const idempotencyRecord = {
  requestFingerprint,
  response,
};

await order.update(
  {
    idempotencyResponse: JSON.stringify(idempotencyRecord),
  },
  {
    transaction,
  }
);
  
await idempotencyReservation.update(
  {
    status: "COMPLETED",
    response: JSON.stringify(response),
    errorMessage: null,
  },
  { transaction }
);
      // ----------------------------------------------
      // Commit
      // ----------------------------------------------
  
   commitAttempted = true;
await transaction.commit();

// --------------------------------------------------
// Notify cancelled REDUCE-ONLY orders
// --------------------------------------------------

const cancelledOrders = positionResult.cancelledOrders || [];

if (cancelledOrders.length > 0) {
  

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

  try {
    await syncLimitOrderSymbol(symbol);
  } catch (syncError) {
    console.error(
      `❌ CANCELLED ORDERS SUBSCRIPTION SYNC FAILED | symbol=${symbol}`,
      syncError.message
    );
  }
}

      // ----------------------------------------------
// Synchronize TP/SL monitoring after commit
// ----------------------------------------------

try {
  if (position.status === "OPEN") {
    await registerTpSlSymbol(symbol);
  } else {
    await releaseTpSlSymbolIfUnused(symbol);
  }
} catch (error) {
  console.error(
    `⚠️ TP/SL subscription synchronization failed for ${symbol}:`,
    error.message
  );
}
   
      console.log(
        `📈 POSITION OPEN | ${symbol} | tradeId=${newTradeId}`
      );
   
 
      console.log(
        `🔎 POSITION SUBSCRIPTION CHECK | ${symbol} | position requirement should remain active`
      );
  return response;
     
   } catch (error) {
  if (!transaction.finished) {
    try {
      await transaction.rollback();
      rollbackSucceeded = true;
    } catch (rollbackError) {
      console.error(
        "Market order rollback failed:",
        rollbackError.message
      );
    }
  }

  if (positionSymbolAcquired) {
    marketStream.releaseSymbol(symbol, "position");
    positionSymbolAcquired = false;
  }

  // Mark FAILED only when rollback is confirmed.
  // Never clear an uncertain commit.
  if (
    ownsIdempotencyReservation &&
    rollbackSucceeded &&
    !commitAttempted
  ) {
    try {
      await idempotencyReservation.update({
        status: "FAILED",
        errorMessage: String(error.message || "Market order failed").slice(0, 2000),
      });
    } catch (statusError) {
      console.error(
        "Failed to update idempotency status:",
        statusError.message
      );
    }
  }

  throw error;
}
  };
  
  // --------------------------------------------------
  // Export
  // --------------------------------------------------
  
  module.exports = {placeMarketOrder,};