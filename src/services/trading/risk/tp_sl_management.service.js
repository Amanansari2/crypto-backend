// const { TradingPosition } = require("../../../models/trading");
// const marketStream = require("../../../websocket/binance_market_stream.service");
// const {
//   toNumber,
// } = require("../calculations/trading_calculation.service");
// // const toNumber = (value) => Number(value);

// /**
//  * Set, modify, or remove TP / SL
//  * for one specific trade.
//  */
// const updateTradeTpSl = async ({
//   accountId,
//   tradeId,
//   takeProfit = undefined,
//   stopLoss = undefined,
// }) => {
//   if (!accountId) {
//     throw new Error("Account ID is required");
//   }

//   if (!tradeId) {
//     throw new Error("tradeId is required");
//   }

//   // --------------------------------------------------
//   // Find exact open trade
//   // --------------------------------------------------

//   const position = await TradingPosition.findOne({
//     where: {
//       accountId,
//       tradeId,
//       status: "OPEN",
//     },
//   });

//   if (!position) {
//     throw new Error(
//       `No open position found for tradeId ${tradeId}`
//     );
//   }

//   const entryPrice = toNumber(position.entryPrice);

//   if (!["LONG", "SHORT"].includes(position.side)) {
//   throw new Error("Invalid position side");
// }

// if (!Number.isFinite(entryPrice) || entryPrice <= 0) {
//   throw new Error("Invalid position entry price");
// }

//   marketStream.requireSymbol(
//     position.symbol,
//     "tpSl"
//   );

//  let marketData;

// try {
//   marketData =
//     await marketStream.waitForMarketData(
//       position.symbol
//     );
// } finally {
//   marketStream.releaseSymbol(
//     position.symbol,
//     "tpSl"
//   );
// }

// const currentPrice =
//   toNumber(marketData.markPrice);

// if (
//   !Number.isFinite(currentPrice) ||
//   currentPrice <= 0
// ) {
//   throw new Error(
//     `Invalid current market price for ${position.symbol}`
//   );
// }

//   // --------------------------------------------------
//   // Keep existing values when not supplied
//   // --------------------------------------------------

//   let newTakeProfit =
//     takeProfit === undefined
//       ? position.takeProfit
//       : takeProfit;

//   let newStopLoss =
//     stopLoss === undefined
//       ? position.stopLoss
//       : stopLoss;

//   // --------------------------------------------------
//   // Convert values
//   // --------------------------------------------------
// const normalizeOptionalPrice = (value, fieldName) => {
//   if (
//     value === null ||
//     (typeof value === "string" && value.trim() === "")
//   ) {
//     return null;
//   }

//   const parsed = toNumber(value);

//   if (!Number.isFinite(parsed) || parsed <= 0) {
//     throw new Error(`Invalid ${fieldName} price`);
//   }

//   return parsed;
// };

// newTakeProfit = normalizeOptionalPrice(
//   newTakeProfit,
//   "take profit"
// );

// newStopLoss = normalizeOptionalPrice(
//   newStopLoss,
//   "stop loss"
// );
//   // --------------------------------------------------
//   // LONG validation
//   // --------------------------------------------------

//   if (position.side === "LONG") {
//     if (
//       newStopLoss !== null &&
//       newStopLoss >= currentPrice
//     ) {
//       throw new Error(
//         `Stop loss must be below current price for LONG. Current: ${currentPrice}, SL: ${newStopLoss}`
//       );
//     }

//     if (
//       newTakeProfit !== null &&
//       ( newTakeProfit <= entryPrice ||
//         newTakeProfit <= currentPrice)
//     ) {
//       throw new Error(
//         `Take profit must be above entry and current price for LONG. Entry: ${entryPrice}, Current:${currentPrice}, TP: ${newTakeProfit}`
//       );
//     }
//     console.log("🔎 TP/SL VALIDATION:", {
//         symbol: position.symbol,
//         side: position.side,
//         entryPrice,
//         currentPrice,
//         takeProfit: newTakeProfit,
//         stopLoss: newStopLoss,
//       });
//   }

//   // --------------------------------------------------
//   // SHORT validation
//   // --------------------------------------------------

//   if (position.side === "SHORT") {
//     if (
//       newStopLoss !== null &&
//       newStopLoss <= currentPrice
//     ) {
//       throw new Error(
//         `Stop loss must be above current price for SHORT. Current: ${currentPrice}, SL: ${newStopLoss}`
//       );
//     }

//     if (
//       newTakeProfit !== null &&
//       (newTakeProfit >= entryPrice ||
//       newTakeProfit >= currentPrice)
//     ) {
//       throw new Error(
//         `Take profit must be below entry and current price for SHORT. Entry: ${entryPrice}, Current:${currentPrice}, TP: ${newTakeProfit}`
//       );
//     }
//   }

//   // --------------------------------------------------
//   // Update exact trade
//   // --------------------------------------------------

//   await position.update({
//     takeProfit: newTakeProfit,
//     stopLoss: newStopLoss,
//   });

//   return {
//     success: true,

//     position: {
//       id: position.id,
//       tradeId: position.tradeId,
//       accountId: position.accountId,
//       symbol: position.symbol,
//       side: position.side,
//       quantity: toNumber(position.quantity),
//       entryPrice,
//       takeProfit:
//         position.takeProfit === null
//           ? null
//           : toNumber(position.takeProfit),
//       stopLoss:
//         position.stopLoss === null
//           ? null
//           : toNumber(position.stopLoss),
//       status: position.status,
//     },
//   };
// };

// module.exports = {
//   updateTradeTpSl,
// };






const { TradingPosition } = require("../../../models/trading");
const marketStream = require("../../../websocket/binance_market_stream.service");
const {
  toNumber,
} = require("../calculations/trading_calculation.service");

/**
 * Set, modify, or remove TP / SL
 * for one specific trade.
 */
const updateTradeTpSl = async ({
  accountId,
  tradeId,
  takeProfit = undefined,
  stopLoss = undefined,
}) => {
  if (!accountId) {
    throw new Error("Account ID is required");
  }

  if (!tradeId) {
    throw new Error("tradeId is required");
  }

  // --------------------------------------------------
  // 1. FIND EXACT OPEN POSITION
  // --------------------------------------------------

  const initialPosition = await TradingPosition.findOne({
    where: {
      accountId,
      tradeId,
      status: "OPEN",
    },
  });

  if (!initialPosition) {
    throw new Error(
      `No open position found for tradeId ${tradeId}`
    );
  }

  const symbol = initialPosition.symbol;

  if (!symbol) {
    throw new Error("Position symbol is missing");
  }

  // --------------------------------------------------
  // 2. REQUIRE MARKET DATA
  // --------------------------------------------------

  const acquired = marketStream.requireSymbol(
    symbol,
    "tpSl"
  );

  if (!acquired) {
    throw new Error(
      `Unable to acquire market data for ${symbol}`
    );
  }

  let marketData;

  try {
    marketData = await marketStream.waitForMarketData(
      symbol
    );
  } finally {
    marketStream.releaseSymbol(symbol, "tpSl");
  }

  if (!marketData) {
    throw new Error(
      `Market data unavailable for ${symbol}`
    );
  }

  const currentPrice = toNumber(marketData.markPrice);

  if (
    !Number.isFinite(currentPrice) ||
    currentPrice <= 0
  ) {
    throw new Error(
      `Invalid current market price for ${symbol}`
    );
  }

  // --------------------------------------------------
  // 3. NORMALIZE OPTIONAL TP / SL VALUES
  // --------------------------------------------------

  const normalizeOptionalPrice = (value, fieldName) => {
    if (
      value === null ||
      (typeof value === "string" && value.trim() === "")
    ) {
      return null;
    }

    const parsed = toNumber(value);

    if (!Number.isFinite(parsed) || parsed <= 0) {
      throw new Error(`Invalid ${fieldName} price`);
    }

    return parsed;
  };

  // --------------------------------------------------
  // 4. TRANSACTION + POSITION ROW LOCK
  // --------------------------------------------------

  const sequelize = TradingPosition.sequelize;

  if (!sequelize) {
    throw new Error(
      "TradingPosition Sequelize instance unavailable"
    );
  }

  return await sequelize.transaction(async (transaction) => {
    // Fetch latest position while locking its row.
    const position = await TradingPosition.findOne({
      where: {
        id: initialPosition.id,
        accountId,
        tradeId,
        status: "OPEN",
      },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });

    if (!position) {
      throw new Error(
        "Position is no longer open. TP/SL update cancelled."
      );
    }

    const entryPrice = toNumber(position.entryPrice);

    if (!["LONG", "SHORT"].includes(position.side)) {
      throw new Error("Invalid position side");
    }

    if (
      !Number.isFinite(entryPrice) ||
      entryPrice <= 0
    ) {
      throw new Error("Invalid position entry price");
    }

    // Keep existing values when not supplied.
    let newTakeProfit =
      takeProfit === undefined
        ? position.takeProfit
        : takeProfit;

    let newStopLoss =
      stopLoss === undefined
        ? position.stopLoss
        : stopLoss;

    newTakeProfit = normalizeOptionalPrice(
      newTakeProfit,
      "take profit"
    );

    newStopLoss = normalizeOptionalPrice(
      newStopLoss,
      "stop loss"
    );

    // --------------------------------------------------
    // 5. LONG VALIDATION
    // --------------------------------------------------

    if (position.side === "LONG") {
      if (
        newStopLoss !== null &&
        newStopLoss >= currentPrice
      ) {
        throw new Error(
          `Stop loss must be below current price for LONG. Current: ${currentPrice}, SL: ${newStopLoss}`
        );
      }

      if (
        newTakeProfit !== null &&
        (
          newTakeProfit <= entryPrice ||
          newTakeProfit <= currentPrice
        )
      ) {
        throw new Error(
          `Take profit must be above entry and current price for LONG. Entry: ${entryPrice}, Current: ${currentPrice}, TP: ${newTakeProfit}`
        );
      }
    }

    // --------------------------------------------------
    // 6. SHORT VALIDATION
    // --------------------------------------------------

    if (position.side === "SHORT") {
      if (
        newStopLoss !== null &&
        newStopLoss <= currentPrice
      ) {
        throw new Error(
          `Stop loss must be above current price for SHORT. Current: ${currentPrice}, SL: ${newStopLoss}`
        );
      }

      if (
        newTakeProfit !== null &&
        (
          newTakeProfit >= entryPrice ||
          newTakeProfit >= currentPrice
        )
      ) {
        throw new Error(
          `Take profit must be below entry and current price for SHORT. Entry: ${entryPrice}, Current: ${currentPrice}, TP: ${newTakeProfit}`
        );
      }
    }

    // --------------------------------------------------
    // 7. UPDATE POSITION
    // --------------------------------------------------

    await position.update(
      {
        takeProfit: newTakeProfit,
        stopLoss: newStopLoss,
      },
      {
        transaction,
      }
    );

    console.log("🔎 TP/SL UPDATED:", {
      tradeId,
      symbol,
      side: position.side,
      entryPrice,
      currentPrice,
      takeProfit: newTakeProfit,
      stopLoss: newStopLoss,
    });

    return {
      success: true,

      position: {
        id: position.id,
        tradeId: position.tradeId,
        accountId: position.accountId,
        symbol: position.symbol,
        side: position.side,
        quantity: toNumber(position.quantity),
        entryPrice,
        takeProfit:
          position.takeProfit == null
            ? null
            : toNumber(position.takeProfit),
        stopLoss:
          position.stopLoss == null
            ? null
            : toNumber(position.stopLoss),
        status: position.status,
      },
    };
  });
};

module.exports = {
  updateTradeTpSl,
};
