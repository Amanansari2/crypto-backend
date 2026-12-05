const {
    TradingPosition,
  } = require("../../../models/trading");
  
  const marketEvents = require("../event/market_event.service");
  const marketStream = require("../../../websocket/binance_market_stream.service");
  const { closeTrade } = require("../positions/trade_close.service");
  const {
  toNumber,
} = require("../calculations/trading_calculation.service");
const restoredTpSlSymbols = new Set();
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
  
  // const toNumber = (value) => Number(value);
  
  /**
   * Check whether a position's TP or SL has been triggered.
   */
  const checkPosition = async (position, markPrice) => {
    const price = toNumber(markPrice);
  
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
        price >= takeProfit
      ) {
        triggerType = "TAKE_PROFIT";
      } else if (
        stopLoss !== null &&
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
        price <= takeProfit
      ) {
        triggerType = "TAKE_PROFIT";
      } else if (
        stopLoss !== null &&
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
  
    const quantity =
      toNumber(position.quantity);
  
    if (!Number.isFinite(quantity) || quantity <= 0) {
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
      });
  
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
        await checkPosition(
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
    attributes: ["takeProfit", "stopLoss"],
  });

  const hasActiveTpSl = positions.some(hasConfiguredTpSl);

  if (!hasActiveTpSl) {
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
    where: {
      status: "OPEN",
    },
    attributes: ["symbol", "takeProfit", "stopLoss"],
  });

  const symbols = [
    ...new Set(
      positions
        .filter(hasConfiguredTpSl)
        .map((position) =>
          String(position.symbol || "")
            .trim()
            .toUpperCase()
        )
        .filter(Boolean)
    ),
  ];

  for (const symbol of symbols) {
    await registerTpSlSymbol(symbol);
  }

  console.log(
    `🔄 Restored TP/SL symbols: ${symbols.length}`,
    symbols
  );
};


const releaseTpSlSymbolIfUnused = async (symbol) => {
  symbol = String(symbol || "").trim().toUpperCase();

  if (!symbol || !restoredTpSlSymbols.has(symbol)) {
    return;
  }

  const positions = await TradingPosition.findAll({
    where: {
      symbol,
      status: "OPEN",
    },
    attributes: ["takeProfit", "stopLoss"],
  });

  const remainingTpSlPositions =
    positions.some(hasConfiguredTpSl);

  if (remainingTpSlPositions) {
    return;
  }

  marketStream.releaseSymbol(symbol, "tpSl");
  marketStream.releaseSharedData(symbol);

  restoredTpSlSymbols.delete(symbol);

  console.log(
    `📴 TP/SL subscription released: ${symbol}`
  );
};


  // --------------------------------------------------
  // Start listener
  // --------------------------------------------------
  
  const startTpSlExecution = () => {
    marketEvents.on(
      "markPrice",
      handleMarkPrice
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

  };