const {
    TradingPosition,
      TradingPositionProtection,
  } = require("../../../../models/trading");
  
  const marketEvents = require("../../event/market_event.service");
  const marketStream = require("../../../../websocket/binance_market_stream.service");
  const { closeTrade } = require("../../positions/trade_close.service");
  const {
  sendToAccount,
} = require("../../../../websocket/trading_client_ws.service");
  const {
  toNumber,
} = require("../../calculations/trading_calculation.service");
const restoredTpSlSymbols = new Set();
const restoredLastTpSlSymbols = new Set();
const processingPositions = new Set();

const hasConfiguredTpSl = (position) => {
  const hasTp =
    position.takeProfit !== null &&
    position.takeProfit !== undefined &&
    position.takeProfit !== "";

  const hasSl =
    position.stopLoss !== null &&
    position.stopLoss !== undefined &&
    position.stopLoss !== "";

  return hasTp || hasSl;
};

const hasLastTpSl = (position) => {
  const hasLastTp =
    position.takeProfit != null &&
    position.takeProfitTriggerSource === "LAST" &&
    position.takeProfitOrderType === "MARKET";

  const hasLastSl =
    position.stopLoss != null &&
    position.stopLossTriggerSource === "LAST" &&
    position.stopLossOrderType === "MARKET";

  return hasLastTp || hasLastSl;
};

  
  // const toNumber = (value) => Number(value);
  
  /**
   * Check whether a position's TP or SL has been triggered.
   */
  const checkPosition = async (
  position,
  currentPrice,
  priceSource = "MARK"
) => {
    const price = toNumber(currentPrice);
  
    if (!Number.isFinite(price) || price <= 0) {
      return;
    }

 
  
   if (!["LONG", "SHORT"].includes(position.side)) {
  return;
}

const takeProfit =
  position.takeProfit === null ||
  position.takeProfit === undefined ||
  position.takeProfit === ""
    ? null
    : toNumber(position.takeProfit);

const stopLoss =
  position.stopLoss === null ||
  position.stopLoss === undefined ||
  position.stopLoss === ""
    ? null
    : toNumber(position.stopLoss);

if (
  (takeProfit !== null &&
    (!Number.isFinite(takeProfit) || takeProfit <= 0)) ||
  (stopLoss !== null &&
    (!Number.isFinite(stopLoss) || stopLoss <= 0))
) {
  console.error(
    `Invalid TP/SL values | tradeId=${position.tradeId}`
  );
  return;
}




  
    let triggerType = null;
  
    // --------------------------------------------------
    // LONG
    // --------------------------------------------------
  
 if (position.side === "LONG") {
  if (
    takeProfit !== null &&
    position.takeProfitTriggerSource === priceSource &&
    position.takeProfitOrderType === "MARKET" &&
    price >= takeProfit
  ) {
    triggerType = "TAKE_PROFIT";
  } else if (
    stopLoss !== null &&
    position.stopLossTriggerSource === priceSource &&
    position.stopLossOrderType === "MARKET" &&
    price <= stopLoss
  ) {
    triggerType = "STOP_LOSS";
  }
}
  
    // --------------------------------------------------
    // SHORT
    // --------------------------------------------------
  
   if (position.side === "SHORT") {
  if (
    takeProfit !== null &&
    position.takeProfitTriggerSource === priceSource &&
    position.takeProfitOrderType === "MARKET" &&
    price <= takeProfit
  ) {
    triggerType = "TAKE_PROFIT";
  } else if (
    stopLoss !== null &&
    position.stopLossTriggerSource === priceSource &&
    position.stopLossOrderType === "MARKET" &&
    price >= stopLoss
  ) {
    triggerType = "STOP_LOSS";
  }
}
  
    if (!triggerType) {
      return;
    }
  
    // --------------------------------------------------
    // Determine closing side
    // --------------------------------------------------
  
    const closingSide =
      position.side === "LONG"
        ? "SELL"
        : "BUY";
  
   // --------------------------------------------------
// MAIN TP/SL: ONLY CLOSE UNALLOCATED QUANTITY
// --------------------------------------------------

const activeProtections =
  await TradingPositionProtection.findAll({
    where: {
      positionId: position.id,
      status: "ACTIVE",
    },
    attributes: ["quantity"],
  });

const allocatedQuantity = activeProtections.reduce(
  (total, protection) =>
    total + toNumber(protection.quantity),
  0
);

const openQuantity = toNumber(position.quantity);

const quantity = Number(
  (openQuantity - allocatedQuantity).toFixed(8)
);

if (
  !Number.isFinite(quantity) ||
  quantity <= 0.00000001
) {
  return;
}

const positionKey = String(position.id);

if (processingPositions.has(positionKey)) {
  return;
}

processingPositions.add(positionKey);
  
    console.log(
      `🎯 ${triggerType} triggered | ` +
      `tradeId=${position.tradeId} | ` +
      `${position.side} ${position.symbol} | ` +
      `trigger=${price}`
    );
  
    try {
      const result = await closeTrade({
        accountId: position.accountId,
        symbol: position.symbol,
        tradeId: position.tradeId,
        quantity,
        side: closingSide,
        orderType:
          triggerType === "TAKE_PROFIT"
            ? "TAKE_PROFIT_MARKET"
            : "STOP_MARKET",
        triggerPrice:
          triggerType === "TAKE_PROFIT"
            ? takeProfit
            : stopLoss,
              isTpSlExecution: true,
      });

      // Clear MAIN TP/SL after successful execution.
// Additional protection remains untouched.
await position.update({
  takeProfit: null,
  stopLoss: null,
});

console.log(
  `🧹 MAIN TP/SL cleared | tradeId=${position.tradeId}`
);

sendToAccount(position.accountId, {
  type: "MAIN_TPSL_COMPLETED",
  accountId: position.accountId,
  positionId: position.id,
  tradeId: position.tradeId,
  symbol: position.symbol,
  status: "COMPLETED",
  timestamp: Date.now(),
});
 
await releaseTpSlSymbolIfUnused(position.symbol);
  
      console.log(
        `✅ ${triggerType} executed | ` +
        `tradeId=${position.tradeId} | ` +
        `positionId=${position.id}`
      );
  
      return result;
    } catch (error) {
      console.error(
        `❌ ${triggerType} execution failed | ` +
        `tradeId=${position.tradeId} |`,
        error.message
      );
    }finally {
      processingPositions.delete(positionKey);
    }
  };

  // --------------------------------------------------
// ADDITIONAL TP/SL PROTECTION EXECUTION
// --------------------------------------------------

const checkAdditionalProtections = async (
  position,
  markPrice
) => {
  const price = toNumber(markPrice);

  if (
    !Number.isFinite(price) ||
    price <= 0 ||
    !["LONG", "SHORT"].includes(position.side)
  ) {
    return;
  }

  const protections =
    await TradingPositionProtection.findAll({
      where: {
        positionId: position.id,
        status: "ACTIVE",
      },
    });

  for (const protection of protections) {
    const protectionKey =
      `${position.id}:${protection.id}`;

    if (processingPositions.has(protectionKey)) {
      continue;
    }

    const takeProfit =
      protection.takeProfit == null ||
      protection.takeProfit === ""
        ? null
        : toNumber(protection.takeProfit);

    const stopLoss =
      protection.stopLoss == null ||
      protection.stopLoss === ""
        ? null
        : toNumber(protection.stopLoss);

    let triggerType = null;

    if (
      takeProfit !== null &&
      Number.isFinite(takeProfit) &&
      protection.takeProfitTriggerSource === "MARK" &&
      protection.takeProfitOrderType === "MARKET"
    ) {
      if (
        (position.side === "LONG" && price >= takeProfit) ||
        (position.side === "SHORT" && price <= takeProfit)
      ) {
        triggerType = "TAKE_PROFIT";
      }
    }

    if (
      !triggerType &&
      stopLoss !== null &&
      Number.isFinite(stopLoss) &&
      protection.stopLossTriggerSource === "MARK" &&
      protection.stopLossOrderType === "MARKET"
    ) {
      if (
        (position.side === "LONG" && price <= stopLoss) ||
        (position.side === "SHORT" && price >= stopLoss)
      ) {
        triggerType = "STOP_LOSS";
      }
    }

    if (!triggerType) continue;

    const quantity = toNumber(protection.quantity);

    if (!Number.isFinite(quantity) || quantity <= 0) {
      continue;
    }

    processingPositions.add(protectionKey);

    try {
      console.log(
        `🎯 ADDITIONAL ${triggerType} triggered | ` +
        `positionId=${position.id} | ` +
        `protectionId=${protection.id} | ` +
        `quantity=${quantity}`
      );

      await closeTrade({
        accountId: position.accountId,
        symbol: position.symbol,
        tradeId: position.tradeId,
        quantity,
        side: position.side === "LONG" ? "SELL" : "BUY",
        orderType:
          triggerType === "TAKE_PROFIT"
            ? "TAKE_PROFIT_MARKET"
            : "STOP_MARKET",
        triggerPrice:
          triggerType === "TAKE_PROFIT"
            ? takeProfit
            : stopLoss,
        isTpSlExecution: true,
        protectionId: protection.id,
      });

      console.log(
        `✅ ADDITIONAL ${triggerType} executed | ` +
        `protectionId=${protection.id}`
      );
    } catch (error) {
      console.error(
        `❌ ADDITIONAL ${triggerType} failed | ` +
        `protectionId=${protection.id} |`,
        error.message
      );
    } finally {
      processingPositions.delete(protectionKey);
    }
  }
};
  
  /**
   * Handle every mark-price update.
   */
  const handleMarkPrice = async ({
    symbol,
    markPrice,
  }) => {
    try {
      const positions =
        await TradingPosition.findAll({
          where: {
            symbol,
            status: "OPEN",
          },
        });
  
      if (!positions.length) {
        return;
      }
  
      for (const position of positions) {
  await checkPosition(position, markPrice);

  await checkAdditionalProtections(
    position,
    markPrice
  );
}
    } catch (error) {
      console.error(
        "❌ TP/SL mark-price handler error:",
        error.message
      );
    }
  }; 

  const handleTickerPrice = async ({ symbol, lastPrice }) => {
  try {
    const positions = await TradingPosition.findAll({
      where: {
        symbol,
        status: "OPEN",
      },
    });

    if (!positions.length) return;

    for (const position of positions) {
      await checkPosition(position, lastPrice, "LAST");
    }
  } catch (error) {
    console.error(
      "❌ TP/SL ticker handler error:",
      error.message
    );
  }
};
    

  
const registerTpSlSymbol = async (symbol) => {
  symbol = String(symbol || "").trim().toUpperCase();

  if (!symbol) {
    throw new Error("TP/SL symbol is required");
  }

  const positions = await TradingPosition.findAll({
    where: {
      symbol,
      status: "OPEN",
    },
   attributes: [
  "id",
  "takeProfit",
  "stopLoss",
  "takeProfitTriggerSource",
  "stopLossTriggerSource",
  "takeProfitOrderType",
  "stopLossOrderType",
],
  });

  const hasMainTpSl = positions.some(hasConfiguredTpSl);

  const hasLastTrigger = positions.some(hasLastTpSl);

if (
  hasLastTrigger &&
  !restoredLastTpSlSymbols.has(symbol)
) {
  marketStream.requireTicker(symbol);
  restoredLastTpSlSymbols.add(symbol);
}

const hasAdditionalProtection = positions.length > 0
  ? await TradingPositionProtection.findOne({
      where: {
        positionId: positions.map((position) => position.id),
        status: "ACTIVE",
      },
      attributes: ["id"],
    })
  : null;

if (!hasMainTpSl && !hasAdditionalProtection) {
  return false;
}

  if (restoredTpSlSymbols.has(symbol)) {
    return true;
  }

  marketStream.requireSymbol(symbol, "tpSl");
  marketStream.requireSharedData(symbol);

  restoredTpSlSymbols.add(symbol);

  console.log(`🎯 TP/SL symbol registered: ${symbol}`);

  return true;
};

const restoreTpSlSymbols = async () => {
  const positions = await TradingPosition.findAll({
    where: { status: "OPEN" },
    attributes: ["id", "symbol", "takeProfit", "stopLoss"],
  });

  if (positions.length === 0) return;

  const positionIds = positions.map((position) => position.id);

  const activeProtections = await TradingPositionProtection.findAll({
    where: {
      positionId: positionIds,
      status: "ACTIVE",
    },
    attributes: ["positionId"],
  });

  const protectedPositionIds = new Set(
    activeProtections.map((protection) => String(protection.positionId))
  );

  const symbols = [
    ...new Set(
      positions
        .filter(
          (position) =>
            hasConfiguredTpSl(position) ||
            protectedPositionIds.has(String(position.id))
        )
        .map((position) => String(position.symbol).toUpperCase())
    ),
  ];

  for (const symbol of symbols) {
    await registerTpSlSymbol(symbol);
  }
};


const releaseTpSlSymbolIfUnused = async (symbol) => {
  symbol = String(symbol || "").trim().toUpperCase();

  if (!symbol || !restoredTpSlSymbols.has(symbol)) return;

  const positions = await TradingPosition.findAll({
    where: {
      symbol,
      status: "OPEN",
    },
    attributes: [
  "id",
  "takeProfit",
  "stopLoss",
  "takeProfitTriggerSource",
  "stopLossTriggerSource",
  "takeProfitOrderType",
  "stopLossOrderType",
],
  });

  const hasMainTpSl = positions.some(hasConfiguredTpSl);

  const hasLastTrigger = positions.some(hasLastTpSl);

if (
  !hasLastTrigger &&
  restoredLastTpSlSymbols.has(symbol)
) {
  marketStream.releaseTicker(symbol);
  restoredLastTpSlSymbols.delete(symbol);

  console.log(`📴 LAST TP/SL ticker released: ${symbol}`);
}

  const activeProtections = positions.length > 0
    ? await TradingPositionProtection.findOne({
        where: {
          positionId: positions.map((position) => position.id),
          status: "ACTIVE",
        },
        attributes: ["id"],
      })
    : null;

  if (hasMainTpSl || activeProtections) return;

  marketStream.releaseSymbol(symbol, "tpSl");
  marketStream.releaseSharedData(symbol);

  restoredTpSlSymbols.delete(symbol);
};

  // --------------------------------------------------
  // Start listener
  // --------------------------------------------------
  
  const startTpSlExecution = () => {
    marketEvents.on(
      "markPrice",
      handleMarkPrice
    );

    marketEvents.on(
  "ticker",
  handleTickerPrice
);
  
    console.log(
      "🎯 TP/SL execution service started"
    );
  };
  
  module.exports = {
    startTpSlExecution,
    restoreTpSlSymbols,
     registerTpSlSymbol,
    handleMarkPrice,
    checkPosition,
    releaseTpSlSymbolIfUnused,
    checkAdditionalProtections,
  };