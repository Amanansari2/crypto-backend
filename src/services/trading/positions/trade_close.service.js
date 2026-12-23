const {
    TradingAccount,
    TradingOrder,
    TradingOrderFill,
    TradingPosition,
    TradingPositionProtection,
    TradingTransaction,
  } = require("../../../models/trading");

  const crypto = require("crypto");
  
  
  const sequelize = require("../../../config/db");
  const marketStream = require("../../../websocket/binance_market_stream.service");
  const {sendToAccount} = require("../../../websocket/trading_client_ws.service");

  // Default Futures taker fee
  const FEE_RATE = Number(
    process.env.TRADING_FEE_RATE || 0.0004
  );

  if (!Number.isFinite(FEE_RATE) || FEE_RATE < 0) {
  throw new Error("Invalid TRADING_FEE_RATE configuration");
}
  
  // const toNumber = (value) => Number(value);
  
  // const round = (value, decimals = 8) => {
  //   return Number(Number(value).toFixed(decimals));
  // };

const { Op } = require("sequelize");

  const {
  round,
  toNumber,
  calculateNotional,
  calculateFee,
  calculateRealizedPnl,
  calculateUnrealizedPnl,
  calculateReleasedMargin,
} = require("../calculations/trading_calculation.service");
  
  /**
   * Close an existing trade.
   *
   * This is the single close engine used by:
   * - Manual reduceOnly MARKET close
   * - Take Profit
   * - Stop Loss
   */
  const closeTrade = async ({
  accountId,
  symbol,
  tradeId,
  quantity,
  side,
  orderType = "MARKET",
  executionPrice = null,
  requestedPrice = null,
  triggerPrice = null,
  isTpSlExecution = false,
  protectionId = null,
}) => {
    const transaction = await sequelize.transaction();
  
    try {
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

if (
  tradeId === undefined ||
  tradeId === null ||
  String(tradeId).trim() === ""
) {
  throw new Error("tradeId is required");
}

accountId = String(accountId).trim();
symbol = String(symbol).trim().toUpperCase();
tradeId = String(tradeId).trim();
side = String(side || "").trim().toUpperCase();
quantity = toNumber(quantity);
orderType = String(orderType || "MARKET")
  .trim()
  .toUpperCase();
  
      if (!accountId) {
        throw new Error("Account ID is required");
      }
  
      if (!symbol) {
        throw new Error("Symbol is required");
      }
  
      if (!tradeId) {
        throw new Error("tradeId is required");
      }

      if (!["BUY", "SELL"].includes(side)) {
  throw new Error("Close side must be BUY or SELL");
}
  
      if (!Number.isFinite(quantity) || quantity <= 0) {
        throw new Error("Close quantity must be greater than 0");
      }

      if (orderType !== "MARKET") {
  throw new Error(
    "Only MARKET close is currently supported"
  );
}

if (
  executionPrice !== null &&
  (
    !Number.isFinite(Number(executionPrice)) ||
    Number(executionPrice) <= 0
  )
) {
  throw new Error("Invalid execution price");
}

const hasRequestedPrice =
  requestedPrice !== undefined &&
  requestedPrice !== null &&
  requestedPrice !== "";

if (hasRequestedPrice) {
  const parsedRequestedPrice = Number(requestedPrice);

  if (
    !Number.isFinite(parsedRequestedPrice) ||
    parsedRequestedPrice <= 0
  ) {
    throw new Error("Invalid requested close price");
  }

  throw new Error(
    "Limit close is not supported yet. Use MARKET close without a price."
  );
}
  
      // --------------------------------------------------
      // Account
      // --------------------------------------------------
  
      const account = await TradingAccount.findOne({
        where: {
          accountId,
          status: "ACTIVE",
        },
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
  
      if (!account) {
        throw new Error("Active trading account not found");
      }
  
      // --------------------------------------------------
      // Position
      // --------------------------------------------------
  
      const position = await TradingPosition.findOne({
        where: {
          tradeId,
          accountId,
          symbol,
          status: "OPEN",
        },
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
  
      if (!position) {
        throw new Error(
          `No open position exists for tradeId ${tradeId}`
        );
      }

      // --------------------------------------------------
// ADDITIONAL TP/SL: LOCK AND VALIDATE PROTECTION
// --------------------------------------------------

let lockedProtection = null;

if (protectionId) {
  lockedProtection = await TradingPositionProtection.findOne({
    where: {
      id: protectionId,
      positionId: position.id,
      accountId,
      status: "ACTIVE",
    },
    transaction,
    lock: transaction.LOCK.UPDATE,
  });

  if (!lockedProtection) {
    throw new Error(
      "Protection is no longer active or does not exist"
    );
  }

  const protectionQuantity = toNumber(
    lockedProtection.quantity
  );

  if (
    !Number.isFinite(protectionQuantity) ||
    protectionQuantity <= 0
  ) {
    throw new Error("Invalid protection quantity");
  }

  if (
  Math.abs(
    round(quantity) - round(protectionQuantity)
  ) > 0.00000001
) {
  throw new Error(
    "Close quantity must match protection quantity"
  );
}
  
  await lockedProtection.update(
  {
    status: "COMPLETED",
  },
  { transaction }
);
}


// --------------------------------------------------
// MAIN TP/SL: VALIDATE CURRENT UNALLOCATED QUANTITY
// --------------------------------------------------

if (isTpSlExecution && !protectionId) {
  const activeProtections =
    await TradingPositionProtection.findAll({
      where: {
        positionId: position.id,
        status: "ACTIVE",
      },
      attributes: ["quantity"],
      transaction,
      lock: transaction.LOCK.UPDATE,
    });

  const allocatedQuantity = round(
    activeProtections.reduce(
      (total, protection) =>
        total + toNumber(protection.quantity),
      0
    )
  );

  const currentMainQuantity = round(
    toNumber(position.quantity) - allocatedQuantity
  );

  if (
    currentMainQuantity <= 0.00000001 ||
    Math.abs(quantity - currentMainQuantity) > 0.00000001
  ) {
    throw new Error(
      "Main TP/SL quantity changed. Trigger must be recalculated."
    );
  }
}
  
      const positionSide = position.side;

      if (!["LONG", "SHORT"].includes(positionSide)) {
  throw new Error("Invalid position side");
}

const expectedCloseSide =
  positionSide === "LONG" ? "SELL" : "BUY";

if (side !== expectedCloseSide) {
  throw new Error(
    `${positionSide} position must be closed with ${expectedCloseSide}`
  );
}
  
      // --------------------------------------------------
      // Execution price
      // --------------------------------------------------
  
      let markPrice;
  
      if (executionPrice === null) {
        const marketData =
          marketStream.getMarketData(symbol);
  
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
  
// console.log("🔎 CLOSE PRICE DEBUG:", {
//   symbol,
//   side,
//   marketData: marketStream.getMarketData(symbol),
//   isPriceFresh: marketStream.isPriceFresh(symbol),
// });

        executionPrice =
          side === "BUY"
            ? toNumber(marketData.askPrice)
            : toNumber(marketData.bidPrice);
  
        markPrice = toNumber(marketData.markPrice);
      } else {
        executionPrice = toNumber(executionPrice);
  
        const marketData =
          marketStream.getMarketData(symbol);
  
        markPrice = marketData
          ? toNumber(marketData.markPrice)
          : executionPrice;
      }
  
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
        markPrice = executionPrice;
      }
  
      // --------------------------------------------------
      // Existing position values
      // --------------------------------------------------
  
      const oldQuantity =
        toNumber(position.quantity);
  
      const oldEntryPrice =
        toNumber(position.entryPrice);
  
      const oldMargin =
        toNumber(position.margin);

        if (
  !Number.isFinite(oldQuantity) ||
  oldQuantity <= 0 ||
  !Number.isFinite(oldEntryPrice) ||
  oldEntryPrice <= 0 ||
  !Number.isFinite(oldMargin) ||
  oldMargin < 0
) {
  throw new Error("Invalid existing position financial data");
}
  
      if (quantity > oldQuantity) {
        throw new Error(
          `Cannot close ${quantity} ${symbol}. Open position quantity is only ${oldQuantity}`
        );
      }
      


// --------------------------------------------------
// MANUAL CLOSE: RECONCILE TP/SL ALLOCATIONS
// --------------------------------------------------

if (!isTpSlExecution) {
  const activeProtections = await TradingPositionProtection.findAll({
    where: {
      positionId: position.id,
      status: "ACTIVE",
    },
    transaction,
    lock: transaction.LOCK.UPDATE,
  });

  const protectionTotal = round(
    activeProtections.reduce(
      (total, protection) =>
        total + toNumber(protection.quantity),
      0
    )
  );

  const mainQuantity = round(oldQuantity - protectionTotal);

  if (mainQuantity < -0.00000001) {
    throw new Error(
      "Protection allocation exceeds open position quantity"
    );
  }

  // Main quantity is consumed first.
  const protectionCloseQuantity = round(
    Math.max(0, quantity - Math.max(0, mainQuantity))
  );

  if (protectionCloseQuantity > 0.00000001) {
    if (protectionTotal <= 0) {
      throw new Error("Invalid active protection allocation");
    }

    // Reduce all active protections by equal absolute quantity.
let remainingToReduce = protectionCloseQuantity;

const quantities = activeProtections.map((protection) => ({
  protection,
  quantity: toNumber(protection.quantity),
}));

while (remainingToReduce > 0.00000001) {
  const eligible = quantities.filter(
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

    item.quantity = round(item.quantity - reduction);
    totalReduced = round(totalReduced + reduction);
  }

  if (totalReduced <= 0) {
    throw new Error(
      "Protection quantity reduction failed"
    );
  }

  remainingToReduce = round(
    remainingToReduce - totalReduced
  );
}

for (const item of quantities) {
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
}


      // --------------------------------------------------
      // Closing notional + fee
      // --------------------------------------------------
  
      // const notional =
      //   quantity * executionPrice;
  
      // const fee =
      //   notional * FEE_RATE;
  

      const notional = calculateNotional(
  quantity,
  executionPrice
);

const fee = calculateFee(
  notional,
  FEE_RATE
);

      // --------------------------------------------------
      // Realized PnL
      // --------------------------------------------------
  
      // let realizedPnl = 0;
  
      // if (positionSide === "LONG") {
      //   realizedPnl =
      //     (executionPrice - oldEntryPrice) *
      //     quantity;
      // } else {
      //   realizedPnl =
      //     (oldEntryPrice - executionPrice) *
      //     quantity;
      // }
  
      // realizedPnl = round(realizedPnl);
      


const realizedPnl = calculateRealizedPnl({
  side: positionSide,
  entryPrice: oldEntryPrice,
  exitPrice: executionPrice,
  quantity,
});

      // --------------------------------------------------
      // Margin release
      // --------------------------------------------------
  
      // const releasedMargin =
      //   oldQuantity > 0
      //     ? oldMargin *
      //       (quantity / oldQuantity)
      //     : 0;
  
  
  const releasedMargin = calculateReleasedMargin({
  oldMargin,
  closeQuantity: quantity,
  oldQuantity,
});
     const remainingQuantity = round(
  oldQuantity - quantity
);

const remainingMargin = Math.max(
  0,
  round(oldMargin - releasedMargin)
);

const remainingUnrealizedPnl =
  remainingQuantity > 0
    ? calculateUnrealizedPnl({
        side: positionSide,
        entryPrice: oldEntryPrice,
        markPrice,
        quantity: remainingQuantity,
      })
    : 0;
  
      // --------------------------------------------------
      // Create closing order
      // --------------------------------------------------
 const closingOrderTradeId = crypto.randomUUID(); 
      const order =
        await TradingOrder.create(
          {
            tradeId: closingOrderTradeId,
            accountId,
            symbol,
            side,
            positionSide,
            orderType,
            quantity,
            price: executionPrice,
            triggerPrice,
            leverage: position.leverage,
            marginMode: position.marginMode,
            reduceOnly: true,
            takeProfit: null,
            stopLoss: null,
            status: "FILLED",
            filledQuantity: quantity,
            averagePrice: executionPrice,
            fee,
            parentOrderId: null,
          },
          {
            transaction,
          }
        );
  
      // --------------------------------------------------
      // Create fill
      // --------------------------------------------------
  
      const fill =
        await TradingOrderFill.create(
          {
            orderId: order.id,
            accountId,
            positionId: position.id,
            symbol,
            side,
            quantity,
            price: executionPrice,
            fee,
            realizedPnl,
          },
          {
            transaction,
          }
        );

        let clearMainTpSl = false;

if (!isTpSlExecution && remainingQuantity > 0) {
  const remainingProtections =
    await TradingPositionProtection.findAll({
      where: {
        positionId: position.id,
        status: "ACTIVE",
      },
      attributes: ["quantity"],
      transaction,
      lock: transaction.LOCK.UPDATE,
    });

  const allocatedQuantity = round(
    remainingProtections.reduce(
      (total, protection) =>
        total + toNumber(protection.quantity),
      0
    )
  );

  const remainingMainQuantity = round(
    remainingQuantity - allocatedQuantity
  );

  clearMainTpSl =
    remainingMainQuantity <= 0.00000001;
}
  
      // --------------------------------------------------
      // Update position
      // --------------------------------------------------
  
      const previousRealizedPnl =
        toNumber(position.realizedPnl);

        if (!Number.isFinite(previousRealizedPnl)) {
  throw new Error("Invalid existing position realized PnL");
}
  
      const totalRealizedPnl =
        previousRealizedPnl +
        realizedPnl;
  
      let updatedPosition;
  
      if (remainingQuantity <= 0) {
        updatedPosition =
          await position.update(
            {
              quantity: 0,
              markPrice,
              margin: 0,
              unrealizedPnl: remainingUnrealizedPnl,
              realizedPnl:
                round(totalRealizedPnl),
              status: "CLOSED",
            },
            {
              transaction,
            }
          );
      } else {
        updatedPosition =
          await position.update(
          {
  quantity: round(remainingQuantity),
  markPrice,
  margin: round(remainingMargin),
  unrealizedPnl: remainingUnrealizedPnl,
  realizedPnl: round(totalRealizedPnl),

  ...(clearMainTpSl
    ? {
        takeProfit: null,
        stopLoss: null,
      }
    : {}),
},
            {
              transaction,
            }
          );
      }
  
      // --------------------------------------------------
      // Account update
      // --------------------------------------------------
  
      const oldBalance =
        toNumber(account.balance);
  
      const oldAvailableBalance =
        toNumber(account.availableBalance);
  
      const oldUsedMargin =
        toNumber(account.usedMargin);
  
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
  
     const newBalance = round(
  oldBalance + realizedPnl
);

const newAvailableBalance = round(
  oldAvailableBalance +
  releasedMargin +
  realizedPnl
);

const rawNewUsedMargin =
  oldUsedMargin - releasedMargin;

if (rawNewUsedMargin < -0.00000001) {
  throw new Error(
    `Margin accounting mismatch. Used margin: ${oldUsedMargin}, Released margin: ${releasedMargin}`
  );
}

const newUsedMargin = round(
  Math.max(0, rawNewUsedMargin)
);

const newTotalFees = round(
  toNumber(account.totalFees) + fee
);

const newRealizedPnl = round(
  toNumber(account.realizedPnl) + realizedPnl
);

if (
  !Number.isFinite(newBalance) ||
  !Number.isFinite(newAvailableBalance) ||
  !Number.isFinite(newUsedMargin) ||
  !Number.isFinite(newTotalFees) ||
  !Number.isFinite(newRealizedPnl) ||
  newTotalFees < 0
) {
  throw new Error("Invalid account financial calculation");
}
  
      await account.update(
        {
          balance:
            round(newBalance),
  
          availableBalance:
            round(newAvailableBalance),
  
          usedMargin:
            round(newUsedMargin),
            realizedPnl: round(newRealizedPnl),
  
          totalFees:
            round(newTotalFees),
        },
        {
          transaction,
        }
      );
  
      // --------------------------------------------------
      // Margin release transaction
      // --------------------------------------------------
  
      await TradingTransaction.create(
        {
          accountId,
  
          type: "MARGIN_RELEASE",
  
          amount:
            round(releasedMargin),
  
         balanceBefore: round(oldBalance),

balanceAfter: round(oldBalance),
  
          referenceType: "ORDER",
  
          referenceId: order.id,
  
          description:
            `Margin released for ${side} ${quantity} ${symbol} trade ${tradeId}`,
        },
        {
          transaction,
        }
      );
  
      // --------------------------------------------------
      // Realized PnL transaction
      // --------------------------------------------------
  
      if (realizedPnl !== 0) {
        await TradingTransaction.create(
          {
            accountId,
  
            type: "REALIZED_PNL",
  
            amount:
              round(realizedPnl),
  
            balanceBefore:
              round(oldBalance),
  
            balanceAfter:
              round(
                oldBalance +
                realizedPnl
              ),
  
            referenceType: "ORDER",
  
            referenceId: order.id,
  
            description:
              `Realized PnL for ${symbol} trade ${tradeId}`,
          },
          {
            transaction,
          }
        );
      }
  
      // --------------------------------------------------
      // Fee transaction
      // --------------------------------------------------
  
      await TradingTransaction.create(
        {
          accountId,
  
          type: "FEE",
  
          amount:
            -round(fee),
  
          balanceBefore:
            round(
              oldBalance +
              realizedPnl
            ),
  
          balanceAfter:
            round(newBalance),
  
          referenceType: "ORDER",
  
          referenceId: order.id,
  
          description:
            `Trading fee for closing ${symbol} trade ${tradeId}`,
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
// ADDITIONAL TP/SL COMPLETED EVENT
// --------------------------------------------------

if (lockedProtection) {
  sendToAccount(accountId, {
    type: "ADDITIONAL_PROTECTION_COMPLETED",
    accountId,
    positionId: position.id,
    protectionId: lockedProtection.id,
    tradeId,
    symbol,
    status: "COMPLETED",
    executedOrderId: order.id,
    orderType,
    quantity,
    timestamp: Date.now(),
  });

  console.log(
    `📡 ADDITIONAL PROTECTION COMPLETED EVENT SENT | protectionId=${lockedProtection.id}`
  );
}

    if (remainingQuantity <= 0) {
  console.log(
    `📴 POSITION CLOSED | ${symbol} | tradeId=${tradeId}`
  );

    // --------------------------------------------------
  // CANCEL PENDING REDUCE-ONLY LIMIT ORDERS
  // --------------------------------------------------

  const cleanupTransaction = await sequelize.transaction();
  const cancelledOrders = [];

  try {
    const pendingOrders = await TradingOrder.findAll({
      where: {
        accountId,
        symbol,
        side: expectedCloseSide,
        reduceOnly: true,
        orderType: "LIMIT",
        status: {
          [Op.in]: ["OPEN", "PARTIALLY_FILLED"],
        },
        ...(account.positionMode === "HEDGE"
          ? { positionSide }
          : {}),
      },
      transaction: cleanupTransaction,
      lock: cleanupTransaction.LOCK.UPDATE,
    });

    for (const pendingOrder of pendingOrders) {
      const filledQuantity = toNumber(
        pendingOrder.filledQuantity
      );

      const remainingOrderQuantity = round(
        toNumber(pendingOrder.quantity) - filledQuantity
      );

      const savedData = pendingOrder.idempotencyResponse;

      let updatedIdempotencyResponse =
        pendingOrder.idempotencyResponse;

      if (savedData?.response?.order) {
        updatedIdempotencyResponse = {
          ...savedData,
          response: {
            ...savedData.response,
            order: {
              ...savedData.response.order,
              status: "CANCELLED",
              filledQuantity,
              remainingQuantity: remainingOrderQuantity,
            },
          },
        };
      }

      await pendingOrder.update(
        {
          status: "CANCELLED",
          idempotencyResponse: updatedIdempotencyResponse,
        },
        {
          transaction: cleanupTransaction,
        }
      );

      cancelledOrders.push({
        id: pendingOrder.id,
        tradeId: pendingOrder.tradeId,
      });
    }

    await cleanupTransaction.commit();
 } catch (error) {
  if (!cleanupTransaction.finished) {
    await cleanupTransaction.rollback();
  }

  console.error(
    `❌ REDUCE-ONLY LIMIT CLEANUP FAILED | ${symbol} | positionId=${position.id}`,
    error
  );
}
  // Notify cancelled orders after DB commit
  for (const cancelledOrder of cancelledOrders) {
    sendToAccount(accountId, {
      type: "LIMIT_ORDER_CANCELLED",
      accountId,
      orderId: cancelledOrder.id,
      tradeId: cancelledOrder.tradeId,
      positionId: position.id,
      symbol,
      status: "CANCELLED",
      reason: "POSITION_CLOSED",
      timestamp: Date.now(),
    });
  }

 if (cancelledOrders.length > 0) {
  try {
    const {
  syncLimitOrderSymbol,
} = require("../execuation/limit/limit_order_execution.service");
    await syncLimitOrderSymbol(symbol);
  } catch (syncError) {
    console.error(
      `❌ LIMIT ORDER SUBSCRIPTION SYNC FAILED | ${symbol}`,
      syncError
    );
  }
}

  try {
    const remainingOpenPositions =
      await TradingPosition.count({
        where: {
          symbol,
          status: "OPEN",
        },
      });

    if (remainingOpenPositions === 0) {
      marketStream.releaseSymbol(symbol, "position");
      marketStream.releaseSharedData(symbol);
    }

    const {
      releaseTpSlSymbolIfUnused,
    } = require("../risk/protection/tp_sl_execution.service");

    await releaseTpSlSymbolIfUnused(symbol);

  } catch (syncError) {
    console.error(
      `❌ POSITION SUBSCRIPTION CLEANUP FAILED | ${symbol}`,
      syncError.message
    );
  }

  sendToAccount(accountId, {
    type: "POSITION_CLOSED",
    accountId,
    positionId: position.id,
    tradeId,
    symbol,
    status: "CLOSED",
    timestamp: Date.now(),
  });
}
  
      return {
        success: true,
  
        order: {
          id: order.id,
          tradeId: order.tradeId,
          accountId,
          symbol,
          side,
          positionSide,
          orderType,
          quantity,
          executionPrice,
          leverage:
            toNumber(position.leverage),
          marginMode:
            position.marginMode,
          reduceOnly: true,
          notional:
            round(notional),
          fee:
            round(fee),
          triggerPrice,
          status: "FILLED",
        },
  
        fill: {
          id: fill.id,
          quantity,
          price: executionPrice,
          fee: round(fee),
          realizedPnl:
            round(realizedPnl),
        },
  
        position: {
          id: updatedPosition.id,
          tradeId:
            updatedPosition.tradeId,
          symbol,
          side:
            updatedPosition.side,
          quantity:
            round(
              toNumber(
                updatedPosition.quantity
              )
            ),
          entryPrice:
            round(
              toNumber(
                updatedPosition.entryPrice
              )
            ),
          markPrice,
          leverage:
            toNumber(
              updatedPosition.leverage
            ),
          margin:
            round(
              toNumber(
                updatedPosition.margin
              )
            ),
          unrealizedPnl:  remainingQuantity > 0
    ? remainingUnrealizedPnl
    : 0,
          realizedPnl:
            round(
              toNumber(
                updatedPosition.realizedPnl
              )
            ),
          status:
            updatedPosition.status,
        },
  
        account: {
          accountId,
  
          balance:
            round(newBalance),
  
          availableBalance:
            round(
              newAvailableBalance
            ),
  
          usedMargin:
            round(newUsedMargin),
            realizedPnl: round(newRealizedPnl),
  
          totalFees:
            round(newTotalFees),
        },
      };
  } catch (error) {
  if (!transaction.finished) {
    await transaction.rollback();
  }

  throw error;
}
  };
  
  module.exports = {
    closeTrade,
  };