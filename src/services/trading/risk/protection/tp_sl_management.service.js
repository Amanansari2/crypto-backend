
const { TradingPosition,  TradingPositionProtection, } = require("../../../../models/trading");
const marketStream = require("../../../../websocket/binance_market_stream.service");
const {
  registerTpSlSymbol,
    releaseTpSlSymbolIfUnused,
} = require("./tp_sl_execution.service");
const {
  toNumber,
} = require("../../calculations/trading_calculation.service");

/**
 * Set, modify, or remove TP / SL
 * for one specific trade.
 */




const updateTradeTpSl = async ({
  accountId,
  tradeId,
  takeProfit = undefined,
  stopLoss = undefined,

  takeProfitOrderType = undefined,
  takeProfitLimitPrice = undefined,

  stopLossOrderType = undefined,
  stopLossLimitPrice = undefined,

  takeProfitTriggerSource = undefined,
  stopLossTriggerSource = undefined,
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
// 2. TEMPORARY MARKET DATA SUBSCRIPTION
// --------------------------------------------------

const acquired = marketStream.requireSymbol(
  symbol,
  "tpSlManagement"
);

if (!acquired) {
  throw new Error(
    `Unable to acquire market data for ${symbol}`
  );
}

let marketData;

try {
  marketData = await marketStream.waitForMarketData(symbol);
} finally {
  marketStream.releaseSymbol(symbol, "tpSlManagement");
}

if (!marketData) {
  throw new Error(
    `Market data unavailable for ${symbol}`
  );
}

const currentPrice = toNumber(marketData.markPrice);

if (!Number.isFinite(currentPrice) || currentPrice <= 0) {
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

 const result = await sequelize.transaction(async (transaction) => {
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
// MAIN TP/SL AVAILABLE QUANTITY VALIDATION
// --------------------------------------------------

const allocatedQuantity = await getActiveProtectionQuantity(
  position.id,
  transaction
);

const openQuantity = toNumber(position.quantity);

const availableMainQuantity = Math.max(
  0,
  Number((openQuantity - allocatedQuantity).toFixed(8))
);

// Only validate when Main TP/SL is being set or updated.
if (
  (newTakeProfit !== null || newStopLoss !== null) &&
  availableMainQuantity <= 0.00000001
) {
  throw new Error(
    "All available position quantity is already allocated to Additional TP/SL. Reduce or cancel Additional TP/SL quantity to set a new Main TP/SL."
  );
}

console.log("📊 MAIN TP/SL QUANTITY CHECK:", {
  tradeId,
  openQuantity,
  allocatedQuantity,
  availableMainQuantity,
});



// Main TP/SL execution settings

const normalizeOrderType = (value, existing, field) => {
  const type =
    value === undefined || value === null || value === ""
      ? (existing || "MARKET")
      : value;

  if (!["MARKET", "LIMIT"].includes(type)) {
    throw new Error(`Invalid ${field}. Use MARKET or LIMIT`);
  }

  return type;
};

const normalizeTriggerSource = (value, existing, field) => {
  const source =
    value === undefined || value === null || value === ""
      ? (existing || "MARK")
      : value;

  if (!["LAST", "MARK", "INDEX"].includes(source)) {
    throw new Error(`Invalid ${field}. Use LAST, MARK or INDEX`);
  }

  return source;
};

const newTakeProfitOrderType = normalizeOrderType(
  takeProfitOrderType,
  position.takeProfitOrderType,
  "takeProfitOrderType"
);

const newStopLossOrderType = normalizeOrderType(
  stopLossOrderType,
  position.stopLossOrderType,
  "stopLossOrderType"
);

const newTakeProfitLimitPrice =
  newTakeProfitOrderType === "MARKET"
    ? null
    : takeProfitLimitPrice === undefined
      ? normalizeOptionalPrice(
          position.takeProfitLimitPrice,
          "take profit limit"
        )
      : normalizeOptionalPrice(
          takeProfitLimitPrice,
          "take profit limit"
        );

const newStopLossLimitPrice =
  newStopLossOrderType === "MARKET"
    ? null
    : stopLossLimitPrice === undefined
      ? normalizeOptionalPrice(
          position.stopLossLimitPrice,
          "stop loss limit"
        )
      : normalizeOptionalPrice(
          stopLossLimitPrice,
          "stop loss limit"
        );

if (
  newTakeProfitOrderType === "LIMIT" &&
  newTakeProfitLimitPrice === null
) {
  throw new Error("Take profit limit price is required");
}

if (
  newStopLossOrderType === "LIMIT" &&
  newStopLossLimitPrice === null
) {
  throw new Error("Stop loss limit price is required");
}

const newTakeProfitTriggerSource = normalizeTriggerSource(
  takeProfitTriggerSource,
  position.takeProfitTriggerSource,
  "takeProfitTriggerSource"
);

const newStopLossTriggerSource = normalizeTriggerSource(
  stopLossTriggerSource,
  position.stopLossTriggerSource,
  "stopLossTriggerSource"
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

    takeProfitOrderType: newTakeProfitOrderType,
    takeProfitLimitPrice: newTakeProfitLimitPrice,

    stopLossOrderType: newStopLossOrderType,
    stopLossLimitPrice: newStopLossLimitPrice,

    takeProfitTriggerSource: newTakeProfitTriggerSource,
    stopLossTriggerSource: newStopLossTriggerSource,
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
        takeProfit: position.takeProfit == null ? null : toNumber(position.takeProfit),
stopLoss: position.stopLoss == null ? null : toNumber(position.stopLoss),

takeProfitOrderType: position.takeProfitOrderType,
takeProfitLimitPrice: position.takeProfitLimitPrice == null
  ? null
  : toNumber(position.takeProfitLimitPrice),

stopLossOrderType: position.stopLossOrderType,
stopLossLimitPrice: position.stopLossLimitPrice == null
  ? null
  : toNumber(position.stopLossLimitPrice),

takeProfitTriggerSource: position.takeProfitTriggerSource,
stopLossTriggerSource: position.stopLossTriggerSource,

status: position.status,
      },
    };
  });


  // --------------------------------------------------
// 8. SYNC PERSISTENT TP/SL SUBSCRIPTION AFTER COMMIT
// --------------------------------------------------

try {
  const updatedPosition = result.position;

  const hasTpSl =
    updatedPosition.takeProfit !== null ||
    updatedPosition.stopLoss !== null;

  if (hasTpSl) {
    await registerTpSlSymbol(symbol);
  } else {
    await releaseTpSlSymbolIfUnused(symbol);
  }
} catch (syncError) {
  console.error(
    `❌ TP/SL SUBSCRIPTION SYNC FAILED | symbol=${symbol}`,
    syncError.message
  );
}

return result;
};




const getProtectionMarketPrice = async (symbol) => {
  const acquired = marketStream.requireSymbol(symbol, "tpSlManagement");

  if (!acquired) {
    throw new Error(`Unable to acquire market data for ${symbol}`);
  }

  let marketData;

  try {
    marketData = await marketStream.waitForMarketData(symbol);
  } finally {
    marketStream.releaseSymbol(symbol, "tpSlManagement");
  }

  const price = toNumber(marketData?.markPrice);

  if (!Number.isFinite(price) || price <= 0) {
    throw new Error(`Invalid market price for ${symbol}`);
  }

  return price;
};

const normalizeProtectionPayload = (data = {}) => {
  const normalizePrice = (value, field) => {
    if (value === undefined || value === null || value === "") {
      return null;
    }

    const number = toNumber(value);

    if (!Number.isFinite(number) || number <= 0) {
      throw new Error(`Invalid ${field}`);
    }

    return number;
  };

  const normalizeOrderType = (value, field) => {
    const type = value ?? "MARKET";

    if (!["MARKET", "LIMIT"].includes(type)) {
      throw new Error(`Invalid ${field}. Use MARKET or LIMIT`);
    }

    return type;
  };

  const normalizeSource = (value, field) => {
    const source = value ?? "MARK";

    if (!["LAST", "MARK", "INDEX"].includes(source)) {
      throw new Error(`Invalid ${field}. Use LAST, MARK or INDEX`);
    }

    return source;
  };

  const takeProfitOrderType = normalizeOrderType(
    data.takeProfitOrderType,
    "takeProfitOrderType"
  );

  const stopLossOrderType = normalizeOrderType(
    data.stopLossOrderType,
    "stopLossOrderType"
  );

  const takeProfitLimitPrice = normalizePrice(
    data.takeProfitLimitPrice,
    "takeProfitLimitPrice"
  );

  const stopLossLimitPrice = normalizePrice(
    data.stopLossLimitPrice,
    "stopLossLimitPrice"
  );

  if (takeProfitOrderType === "LIMIT" && !takeProfitLimitPrice) {
    throw new Error("Take profit limit price is required for LIMIT order");
  }

  if (stopLossOrderType === "LIMIT" && !stopLossLimitPrice) {
    throw new Error("Stop loss limit price is required for LIMIT order");
  }

  return {
    takeProfit: normalizePrice(data.takeProfit, "takeProfit"),
    stopLoss: normalizePrice(data.stopLoss, "stopLoss"),

    takeProfitOrderType,
    takeProfitLimitPrice,

    stopLossOrderType,
    stopLossLimitPrice,

    takeProfitTriggerSource: normalizeSource(
      data.takeProfitTriggerSource,
      "takeProfitTriggerSource"
    ),

    stopLossTriggerSource: normalizeSource(
      data.stopLossTriggerSource,
      "stopLossTriggerSource"
    ),
  };
};

const validateProtectionPrices = ({
  side,
  entryPrice,
  currentPrice,
  takeProfit,
  stopLoss,
}) => {
  if (side === "LONG") {
    if (stopLoss !== null && stopLoss >= currentPrice) {
      throw new Error("Stop loss must be below current price for LONG");
    }

    if (
      takeProfit !== null &&
      (takeProfit <= entryPrice || takeProfit <= currentPrice)
    ) {
      throw new Error(
        "Take profit must be above entry and current price for LONG"
      );
    }
  } else if (side === "SHORT") {
    if (stopLoss !== null && stopLoss <= currentPrice) {
      throw new Error("Stop loss must be above current price for SHORT");
    }

    if (
      takeProfit !== null &&
      (takeProfit >= entryPrice || takeProfit >= currentPrice)
    ) {
      throw new Error(
        "Take profit must be below entry and current price for SHORT"
      );
    }
  } else {
    throw new Error("Invalid position side");
  }
};

const getActiveProtectionQuantity = async (positionId, transaction) => {
  const protections = await TradingPositionProtection.findAll({
    where: {
      positionId,
      status: "ACTIVE",
    },
    attributes: ["quantity"],
    transaction,
  });

  return protections.reduce(
    (total, item) => total + toNumber(item.quantity),
    0
  );
};

// CREATE ADDITIONAL PROTECTION
const createAdditionalProtection = async ({
  accountId,
  positionId,
  quantity,
  ...data
}) => {
  if (!accountId || !positionId) {
    throw new Error("Account ID and position ID are required");
  }

  const requestedQuantity = toNumber(quantity);

  if (!Number.isFinite(requestedQuantity) || requestedQuantity <= 0) {
    throw new Error("Protection quantity must be greater than zero");
  }

  const sequelize = TradingPosition.sequelize;
  const initialPosition = await TradingPosition.findOne({
    where: { id: positionId, accountId, status: "OPEN" },
  });

  if (!initialPosition) {
    throw new Error("Open position not found");
  }

  const currentPrice = await getProtectionMarketPrice(initialPosition.symbol);
  const payload = normalizeProtectionPayload(data);

  validateProtectionPrices({
    side: initialPosition.side,
    entryPrice: toNumber(initialPosition.entryPrice),
    currentPrice,
    ...payload,
  });

  const result = await sequelize.transaction(async (transaction) => {
    const position = await TradingPosition.findOne({
      where: { id: positionId, accountId, status: "OPEN" },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });

    if (!position) {
      throw new Error("Position is no longer open");
    }

    const allocated = await getActiveProtectionQuantity(
      position.id,
      transaction
    );

    const openQuantity = toNumber(position.quantity);
const mainQuantity = openQuantity - allocated;

const isMainTpSlActive =
  position.takeProfit !== null ||
  position.stopLoss !== null;

if (
  isMainTpSlActive &&
  requestedQuantity >= mainQuantity - 0.000000001
) {
  throw new Error(
    `Additional TP/SL quantity must be less than available position quantity. Maximum allowed: ${Math.max(0, mainQuantity - 0.00000001)}`
  );
}

if (requestedQuantity > mainQuantity + 0.000000001) {
  throw new Error(
    `Insufficient unallocated quantity. Main quantity available: ${Math.max(0, mainQuantity)}`
  );
}

    const protection = await TradingPositionProtection.create(
      {
        positionId: position.id,
        accountId,
        quantity: requestedQuantity,
        ...payload,
        status: "ACTIVE",
      },
      { transaction }
    );

    return {
      protection,
      mainQuantity: Math.max(0, mainQuantity - requestedQuantity),
    };
  });

  await registerTpSlSymbol(initialPosition.symbol);

  return {
    success: true,
    protection: result.protection,
    mainQuantity: result.mainQuantity,
  };
};

// MODIFY EXISTING ADDITIONAL PROTECTION
const updateAdditionalProtection = async ({
  accountId,
  positionId,
  protectionId,
  quantity,
  ...data
}) => {
  if (!accountId || !positionId || !protectionId) {
    throw new Error("Account ID, position ID and protection ID are required");
  }

  const requestedQuantity = toNumber(quantity);

  if (!Number.isFinite(requestedQuantity) || requestedQuantity <= 0) {
    throw new Error("Protection quantity must be greater than zero");
  }

  const initialPosition = await TradingPosition.findOne({
    where: { id: positionId, accountId, status: "OPEN" },
  });

  if (!initialPosition) {
    throw new Error("Open position not found");
  }

 const currentPrice = await getProtectionMarketPrice(initialPosition.symbol);

  const result = await TradingPosition.sequelize.transaction(
    async (transaction) => {
      const position = await TradingPosition.findOne({
        where: { id: positionId, accountId, status: "OPEN" },
        transaction,
        lock: transaction.LOCK.UPDATE,
      });

      if (!position) {
        throw new Error("Position is no longer open");
      }

      const protection = await TradingPositionProtection.findOne({
        where: {
          id: protectionId,
          positionId,
          accountId,
          status: "ACTIVE",
        },
        transaction,
        lock: transaction.LOCK.UPDATE,
      });

      if (!protection) {
        throw new Error("Active protection not found");
      }

      const payload = normalizeProtectionPayload({
  takeProfit:
    data.takeProfit === undefined
      ? protection.takeProfit
      : data.takeProfit,

  stopLoss:
    data.stopLoss === undefined
      ? protection.stopLoss
      : data.stopLoss,

  takeProfitOrderType:
    data.takeProfitOrderType === undefined
      ? protection.takeProfitOrderType
      : data.takeProfitOrderType,

  takeProfitLimitPrice:
    data.takeProfitLimitPrice === undefined
      ? protection.takeProfitLimitPrice
      : data.takeProfitLimitPrice,

  stopLossOrderType:
    data.stopLossOrderType === undefined
      ? protection.stopLossOrderType
      : data.stopLossOrderType,

  stopLossLimitPrice:
    data.stopLossLimitPrice === undefined
      ? protection.stopLossLimitPrice
      : data.stopLossLimitPrice,

  takeProfitTriggerSource:
    data.takeProfitTriggerSource === undefined
      ? protection.takeProfitTriggerSource
      : data.takeProfitTriggerSource,

  stopLossTriggerSource:
    data.stopLossTriggerSource === undefined
      ? protection.stopLossTriggerSource
      : data.stopLossTriggerSource,
});

validateProtectionPrices({
  side: position.side,
  entryPrice: toNumber(position.entryPrice),
  currentPrice,
  ...payload,
});

      const allocated = await getActiveProtectionQuantity(
        position.id,
        transaction
      );

    const openQuantity = toNumber(position.quantity);
const otherAllocated = allocated - toNumber(protection.quantity);
const available = openQuantity - otherAllocated;

const isMainTpSlActive =
  position.takeProfit != null ||
  position.stopLoss != null;

// Main TP/SL active: Additional cannot consume
// the entire remaining available quantity.
if (
  isMainTpSlActive &&
  requestedQuantity >= available - 0.000000001
) {
  throw new Error(
    `Additional TP/SL quantity must be less than available position quantity. Maximum allowed: ${Math.max(0, available - 0.00000001)}`
  );
}

if (requestedQuantity > available + 0.000000001) {
  throw new Error(
    `Insufficient quantity. Maximum available: ${Math.max(0, available)}`
  );
}

      await protection.update(
        {
          quantity: requestedQuantity,
          ...payload,
        },
        { transaction }
      );

      return {
        protection,
        mainQuantity: Math.max(0, available - requestedQuantity),
      };
    }
  );

  await registerTpSlSymbol(initialPosition.symbol);

  return {
    success: true,
    protection: result.protection,
    mainQuantity: result.mainQuantity,
  };
};

// CANCEL ADDITIONAL PROTECTION
const cancelAdditionalProtection = async ({
  accountId,
  positionId,
  protectionId,
}) => {
  if (!accountId || !positionId || !protectionId) {
    throw new Error("Account ID, position ID and protection ID are required");
  }

  const result = await TradingPosition.sequelize.transaction(
    async (transaction) => {
      const position = await TradingPosition.findOne({
        where: { id: positionId, accountId, status: "OPEN" },
        transaction,
        lock: transaction.LOCK.UPDATE,
      });

      if (!position) {
        throw new Error("Open position not found");
      }

      const protection = await TradingPositionProtection.findOne({
        where: {
          id: protectionId,
          positionId,
          accountId,
          status: "ACTIVE",
        },
        transaction,
        lock: transaction.LOCK.UPDATE,
      });

      if (!protection) {
        throw new Error("Active protection not found");
      }

      await protection.update(
        { status: "CANCELLED" },
        { transaction }
      );

      const allocated = await getActiveProtectionQuantity(
        position.id,
        transaction
      );

      return {
        cancelledProtectionId: protection.id,
        mainQuantity: Math.max(
          0,
          toNumber(position.quantity) - allocated
        ),
      };
    }
  );

 const position = await TradingPosition.findByPk(positionId);

if (position?.symbol) {
  await releaseTpSlSymbolIfUnused(position.symbol);
}

  return {
    success: true,
    ...result,
  };
};


module.exports = {
  updateTradeTpSl,
    createAdditionalProtection,
  updateAdditionalProtection,
  cancelAdditionalProtection,
};
