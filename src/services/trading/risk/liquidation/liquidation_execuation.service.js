
const {
    toNumber,
    round,
    calculateNotional,
    calculateRealizedPnl,
    calculateReleasedMargin,
} = require("../../calculations/trading_calculation.service");

const {
    calculateAccountRiskSnapshot,
} = require("../account/account_risk.service");

const {
    calculatePositionRiskSnapshot,
} = require("../position/position_risk.service");

const {
    TradingAccount,
    TradingOrder,
    TradingOrderFill,
    TradingPosition,
    TradingPositionProtection,
    TradingTransaction,
} = require("../../../../models/trading");

const marketStream = require("../../../../websocket/binance_market_stream.service");

const {
    buildReservedOrders,
} = require("../../calculations/account_calculation.service");


const {
    sendToAccount,
} = require("../../../../websocket/trading_client_ws.service");

// --------------------------------------------------
// Detect Liquidation Candidates
// --------------------------------------------------

const detectLiquidationCandidates = async ({
    account,
    positions = [],
    reservedOrders = [],
    markPrices,
    transaction = null,
}) => {
    if (!account) {
        throw new Error("Account is required");
    }

    // Reuse existing centralized account and position risk.
    const accountRisk = await calculateAccountRiskSnapshot({
        account,
        positions,
        reservedOrders,
        markPrices,
        transaction,
    });

    const liquidationCandidates = [];

    // --------------------------------------------------
    // ISOLATED LIQUIDATION DETECTION
    // --------------------------------------------------

    for (const position of accountRisk.isolatedRisk.positions) {
        const isolatedEquity = round(
            toNumber(position.margin) +
            toNumber(position.unrealizedPnl)
        );

        const maintenanceMargin = toNumber(
            position.maintenanceMargin
        );

        if (isolatedEquity <= maintenanceMargin) {
            liquidationCandidates.push({
                positionId: position.positionId,
                tradeId: position.tradeId,
                accountId: position.accountId,
                symbol: position.symbol,
                side: position.side,
                marginMode: "ISOLATED",
                quantity: position.quantity,
                markPrice: position.markPrice,
                isolatedEquity,
                maintenanceMargin,
                liquidationRequired: true,
                reason: "ISOLATED_MARGIN_BREACH",
            });
        }
    }

    // --------------------------------------------------
    // CROSS ACCOUNT-LEVEL LIQUIDATION DETECTION
    // --------------------------------------------------

    if (accountRisk.crossRisk.liquidationRequired) {
        for (const position of accountRisk.positions) {
            if (position.marginMode !== "CROSS") {
                continue;
            }

            liquidationCandidates.push({
                positionId: position.positionId,
                tradeId: position.tradeId,
                accountId: position.accountId,
                symbol: position.symbol,
                side: position.side,
                marginMode: "CROSS",
                quantity: position.quantity,
                markPrice: position.markPrice,
                crossPoolEquity:
                    accountRisk.crossRisk.crossPoolEquity,
                maintenanceMargin:
                    accountRisk.crossRisk.maintenanceMargin,
                liquidationRequired: true,
                reason: "CROSS_ACCOUNT_MARGIN_BREACH",
            });
        }
    }

    return {
        accountId: String(account.accountId),

        liquidationRequired:
            liquidationCandidates.length > 0,

        candidates: liquidationCandidates,

        crossRisk: accountRisk.crossRisk,

        isolatedRisk: accountRisk.isolatedRisk,

        timestamp: Date.now(),
    };
};


// --------------------------------------------------
// Execute Liquidation - Transaction Setup
// --------------------------------------------------

const executeLiquidationCandidate = async (candidate) => {
    if (!candidate || !candidate.accountId || !candidate.tradeId) {
        throw new Error("Valid liquidation candidate is required");
    }

    const transaction = await TradingAccount.sequelize.transaction();

    try {
        const account = await TradingAccount.findOne({
            where: {
                accountId: candidate.accountId,
                status: "ACTIVE",
            },
            transaction,
            lock: transaction.LOCK.UPDATE,
        });

        if (!account) {
            throw new Error("Active trading account not found");
        }

        const position = await TradingPosition.findOne({
            where: {
                tradeId: candidate.tradeId,
                accountId: candidate.accountId,
                status: "OPEN",
            },
            transaction,
            lock: transaction.LOCK.UPDATE,
        });

        if (!position) {
            throw new Error("Open liquidation position not found");
        }

        // --------------------------------------------------
        // Validate Liquidation Position
        // --------------------------------------------------

        if (
            position.marginMode !== candidate.marginMode ||
            position.side !== candidate.side
        ) {
            throw new Error("Liquidation candidate does not match position");
        }

        const quantity = toNumber(position.quantity);

        if (!Number.isFinite(quantity) || quantity <= 0) {
            throw new Error("Invalid liquidation position quantity");
        }

        const closeSide = position.side === "LONG" ? "SELL" : "BUY";

        const liquidationDetails = {
            accountId: String(account.accountId),
            positionId: position.id,
            tradeId: position.tradeId,
            symbol: position.symbol,
            side: closeSide,
            positionSide: position.side,
            quantity,
            marginMode: position.marginMode,
            leverage: position.leverage,
        };

        const liquidationOrderData = {
            accountId: liquidationDetails.accountId,
            symbol: liquidationDetails.symbol,
            side: liquidationDetails.side,
            positionSide: liquidationDetails.positionSide,
            orderType: "MARKET",
            quantity: liquidationDetails.quantity,
            leverage: liquidationDetails.leverage,
            marginMode: liquidationDetails.marginMode,
            reduceOnly: true,
            status: "NEW",
            filledQuantity: 0,
            fee: 0,
        };

        // --------------------------------------------------
        // Validate Live Liquidation Price
        // --------------------------------------------------

        const marketData = marketStream.getMarketData(
            liquidationDetails.symbol
        );

        if (!marketData) {
            throw new Error(
                `Live market data unavailable for ${liquidationDetails.symbol}`
            );
        }

        if (!marketStream.isPriceFresh(liquidationDetails.symbol)) {
            throw new Error(
                `Market data for ${liquidationDetails.symbol} is stale`
            );
        }

        const executionPrice =
            closeSide === "BUY"
                ? toNumber(marketData.askPrice)
                : toNumber(marketData.bidPrice);

        const markPrice = toNumber(marketData.markPrice);

        if (
            !Number.isFinite(executionPrice) ||
            executionPrice <= 0 ||
            !Number.isFinite(markPrice) ||
            markPrice <= 0
        ) {
            throw new Error("Invalid liquidation market price");
        }

        // --------------------------------------------------
// Revalidate ISOLATED Liquidation Condition
// --------------------------------------------------

if (position.marginMode === "ISOLATED") {
    const freshRisk = await calculatePositionRiskSnapshot({
        position,
        markPrice,
        transaction,
    });

    const isolatedEquity = round(
        toNumber(position.margin) +
        toNumber(freshRisk.unrealizedPnl)
    );

    if (isolatedEquity > toNumber(freshRisk.maintenanceMargin)) {
        await transaction.rollback();

        return {
            success: false,
            message: "Liquidation condition no longer exists",
            liquidationRequired: false,
        };
    }
}


// --------------------------------------------------
// Revalidate CROSS Account Liquidation Condition
// --------------------------------------------------

if (position.marginMode === "CROSS") {
    const openPositions = await TradingPosition.findAll({
        where: {
            accountId: String(account.accountId),
            status: "OPEN",
        },
        transaction,
        lock: transaction.LOCK.UPDATE,
    });

    const freshMarkPrices = {};

    for (const openPosition of openPositions) {
        const liveData = marketStream.getMarketData(openPosition.symbol);

        if (
            !liveData ||
            !marketStream.isPriceFresh(openPosition.symbol)
        ) {
            throw new Error(
                `Fresh market data unavailable for ${openPosition.symbol}`
            );
        }

        const freshMarkPrice = toNumber(liveData.markPrice);

        if (!Number.isFinite(freshMarkPrice) || freshMarkPrice <= 0) {
            throw new Error(`Invalid mark price for ${openPosition.symbol}`);
        }

        freshMarkPrices[openPosition.symbol] = freshMarkPrice;
    }


    const activeLimitOrders = await TradingOrder.findAll({
    where: {
        accountId: String(account.accountId),
        orderType: "LIMIT",
        status: ["OPEN", "PARTIALLY_FILLED"],
    },
    attributes: [
        "id",
        "orderType",
        "status",
        "marginMode",
    ],
    transaction,
    lock: transaction.LOCK.UPDATE,
});

let marginTransactions = [];

if (activeLimitOrders.length > 0) {
    const orderIds = activeLimitOrders.map((order) => order.id);

    marginTransactions = await TradingTransaction.findAll({
        where: {
            accountId: String(account.accountId),
            type: "MARGIN",
            referenceType: "ORDER",
            referenceId: orderIds,
        },
        attributes: [
            "type",
            "referenceType",
            "referenceId",
            "amount",
            "description",
        ],
        transaction,
    });
}

const reservedOrders = buildReservedOrders({
    orders: activeLimitOrders,
    marginTransactions,
});

    const freshAccountRisk = await calculateAccountRiskSnapshot({
        account,
        positions: openPositions,
        reservedOrders,
        markPrices: freshMarkPrices,
        transaction,
    });

    if (!freshAccountRisk.crossRisk.liquidationRequired) {
        await transaction.rollback();

        return {
            success: false,
            message: "Cross liquidation condition no longer exists",
            liquidationRequired: false,
        };
    }
}

        // --------------------------------------------------
// Calculate Liquidation PnL and Margin Release
// --------------------------------------------------

const realizedPnl = calculateRealizedPnl({
  side: position.side,
  entryPrice: toNumber(position.entryPrice),
  exitPrice: executionPrice,
  quantity,
});

const releasedMargin = calculateReleasedMargin({
  oldMargin: toNumber(position.margin),
  closeQuantity: quantity,
  oldQuantity: toNumber(position.quantity),
});

const remainingQuantity = round(
  toNumber(position.quantity) - quantity
);

if (
  !Number.isFinite(realizedPnl) ||
  !Number.isFinite(releasedMargin) ||
  remainingQuantity < 0
) {
  throw new Error("Invalid liquidation calculation");
}

// --------------------------------------------------
// Create Liquidation MARKET Order
// --------------------------------------------------

const order = await TradingOrder.create(
  {
    tradeId: require("crypto").randomUUID(),
    accountId: String(account.accountId),
    symbol: position.symbol,
    side: closeSide,
    positionSide: position.side,
    orderType: "MARKET",
    quantity,
    price: executionPrice,
    leverage: position.leverage,
    marginMode: position.marginMode,
    reduceOnly: true,
    status: "FILLED",
    filledQuantity: quantity,
    averagePrice: executionPrice,
    fee: 0,
    parentOrderId: null,
  },
  { transaction }
);

// --------------------------------------------------
// Create Liquidation Fill
// --------------------------------------------------

const fill = await TradingOrderFill.create(
  {
    orderId: order.id,
    accountId: String(account.accountId),
    positionId: position.id,
    symbol: position.symbol,
    side: closeSide,
    quantity,
    price: executionPrice,
    fee: 0,
    realizedPnl,
  },
  { transaction }
);



// --------------------------------------------------
// Close Liquidated Position
// --------------------------------------------------

const previousRealizedPnl = toNumber(
  position.realizedPnl
);

if (!Number.isFinite(previousRealizedPnl)) {
  throw new Error("Invalid existing position realized PnL");
}

const totalRealizedPnl = round(
  previousRealizedPnl + realizedPnl
);

await position.update(
  {
    quantity: 0,
    markPrice,
    margin: 0,
    unrealizedPnl: 0,
    realizedPnl: totalRealizedPnl,
    status: "CLOSED",
  },
  { transaction }
);

// --------------------------------------------------
// CANCEL ACTIVE POSITION PROTECTIONS
// --------------------------------------------------

await TradingPositionProtection.update(
    {
        status: "CANCELLED",
    },
    {
        where: {
            positionId: position.id,
            accountId: String(account.accountId),
            status: "ACTIVE",
        },
        transaction,
    }
);


// --------------------------------------------------
// CANCEL PENDING REDUCE-ONLY LIMIT ORDERS
// --------------------------------------------------

const cancelledLimitOrders = [];

const pendingOrders = await TradingOrder.findAll({
    where: {
        accountId: String(account.accountId),
        symbol: position.symbol,
        side: closeSide,
        reduceOnly: true,
        orderType: "LIMIT",
        status: ["OPEN", "PARTIALLY_FILLED"],
        ...(account.positionMode === "HEDGE"
            ? { positionSide: position.side }
            : {}),
    },
    transaction,
    lock: transaction.LOCK.UPDATE,
});

for (const pendingOrder of pendingOrders) {
    const filledQuantity = toNumber(pendingOrder.filledQuantity || 0);

    const remainingQuantity = round(
        toNumber(pendingOrder.quantity) - filledQuantity
    );

    let updatedIdempotencyResponse =
        pendingOrder.idempotencyResponse;

    const savedData = pendingOrder.idempotencyResponse;

    if (savedData?.response?.order) {
        updatedIdempotencyResponse = {
            ...savedData,
            response: {
                ...savedData.response,
                order: {
                    ...savedData.response.order,
                    status: "CANCELLED",
                    filledQuantity,
                    remainingQuantity,
                },
            },
        };
    }

    await pendingOrder.update(
        {
            status: "CANCELLED",
            idempotencyResponse: updatedIdempotencyResponse,
        },
        { transaction }
    );

    cancelledLimitOrders.push({
        id: pendingOrder.id,
        tradeId: pendingOrder.tradeId,
    });
}


// --------------------------------------------------
// Update Trading Account
// --------------------------------------------------

const oldBalance = toNumber(account.balance);
const oldAvailableBalance = toNumber(account.availableBalance);
const oldUsedMargin = toNumber(account.usedMargin);

if (
  !Number.isFinite(oldBalance) ||
  !Number.isFinite(oldAvailableBalance) ||
  !Number.isFinite(oldUsedMargin) ||
  oldUsedMargin < 0
) {
  throw new Error("Invalid trading account financial data");
}

const newBalance = round(
  oldBalance + realizedPnl
);

const newAvailableBalance = round(
  oldAvailableBalance + releasedMargin + realizedPnl
);

const rawNewUsedMargin = oldUsedMargin - releasedMargin;

if (rawNewUsedMargin < -0.00000001) {
  throw new Error("Liquidation margin accounting mismatch");
}

const newUsedMargin = round(
  Math.max(0, rawNewUsedMargin)
);

await account.update(
  {
    balance: newBalance,
    availableBalance: newAvailableBalance,
    usedMargin: newUsedMargin,
    realizedPnl: round(
      toNumber(account.realizedPnl) + realizedPnl
    ),
  },
  { transaction }
);


// --------------------------------------------------
// Create Liquidation Transaction
// --------------------------------------------------

await TradingTransaction.create(
  {
    accountId: String(account.accountId),
    type: "LIQUIDATION",
    amount: round(realizedPnl),
    balanceBefore: oldBalance,
    balanceAfter: newBalance,
    referenceType: "ORDER",
    referenceId: order.id,
    description: `Liquidation executed for ${position.symbol} trade ${position.tradeId}`,
  },
  { transaction }
);

// --------------------------------------------------
// Create Margin Release Transaction
// --------------------------------------------------

await TradingTransaction.create(
  {
    accountId: String(account.accountId),
    type: "MARGIN_RELEASE",
    amount: round(releasedMargin),
    balanceBefore: oldBalance,
    balanceAfter: oldBalance,
    referenceType: "ORDER",
    referenceId: order.id,
    description: `Margin released after liquidation of ${position.symbol}`,
  },
  { transaction }
);

       await transaction.commit();


       // --------------------------------------------------
// NOTIFY CANCELLED LIMIT ORDERS
// --------------------------------------------------

for (const cancelledOrder of cancelledLimitOrders) {
    sendToAccount(String(account.accountId), {
        type: "LIMIT_ORDER_CANCELLED",
        accountId: String(account.accountId),
        orderId: cancelledOrder.id,
        tradeId: cancelledOrder.tradeId,
        positionId: position.id,
        symbol: position.symbol,
        status: "CANCELLED",
        reason: "LIQUIDATION",
        timestamp: Date.now(),
    });
}


// --------------------------------------------------
// LIQUIDATION MARKET SUBSCRIPTION CLEANUP
// --------------------------------------------------

// Sync pending LIMIT order subscriptions
try {
    const {
        syncLimitOrderSymbol,
    } = require("../../execuation/limit/limit_order_execution.service");

    await syncLimitOrderSymbol(position.symbol);
} catch (error) {
    console.error(
        `❌ LIMIT SUBSCRIPTION CLEANUP FAILED | ${position.symbol}`,
        error.message
    );
}

// Release TP/SL subscription if no longer required
try {
    const {
        releaseTpSlSymbolIfUnused,
    } = require("../protection/tp_sl_execution.service");

    await releaseTpSlSymbolIfUnused(position.symbol);
} catch (error) {
    console.error(
        `❌ TP/SL SUBSCRIPTION CLEANUP FAILED | ${position.symbol}`,
        error.message
    );
}

// Release position market-data subscription if unused
try {
    const remainingOpenPositions = await TradingPosition.count({
        where: {
            symbol: position.symbol,
            status: "OPEN",
        },
    });

    if (remainingOpenPositions === 0) {
        marketStream.releaseSymbol(position.symbol, "position");
        marketStream.releaseSharedData(position.symbol);
    }
} catch (error) {
    console.error(
        `❌ POSITION SUBSCRIPTION CLEANUP FAILED | ${position.symbol}`,
        error.message
    );
}
       // --------------------------------------------------
// LIQUIDATION POSITION CLOSED WEBSOCKET EVENT
// --------------------------------------------------

try {
    sendToAccount(String(account.accountId), {
        type: "POSITION_CLOSED",
        accountId: String(account.accountId),
        positionId: position.id,
        tradeId: position.tradeId,
        symbol: position.symbol,
        status: "CLOSED",
        reason: "LIQUIDATION",
        orderId: order.id,
        realizedPnl,
        executionPrice,
        marginMode: position.marginMode,
        timestamp: Date.now(),
    });

    console.log(
        `📡 LIQUIDATION POSITION_CLOSED EVENT SENT | tradeId=${position.tradeId}`
    );
} catch (wsError) {
    console.error(
        "❌ LIQUIDATION WEBSOCKET EVENT FAILED:",
        wsError.message
    );
}

return {
  success: true,
  message: "Liquidation executed successfully",
  accountId: String(account.accountId),
  positionId: position.id,
  tradeId: position.tradeId,
  symbol: position.symbol,
  orderId: order.id,
  fillId: fill.id,
  orderType: "MARKET",
  reduceOnly: true,
  quantity,
  executionPrice,
  markPrice,
  realizedPnl,
  releasedMargin,
  timestamp: Date.now(),
};
    } catch (error) {
        if (!transaction.finished) {
            await transaction.rollback();
        }

        throw error;
    }
};

module.exports = {
    detectLiquidationCandidates,
     executeLiquidationCandidate,
};
