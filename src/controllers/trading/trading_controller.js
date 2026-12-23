


const tradingEngine = require(
 "../../services/trading/execuation/market/trading_engine.service.js"
);

const {
  updateTradeTpSl,
   createAdditionalProtection,
  updateAdditionalProtection,
  cancelAdditionalProtection,
} = require(
  "../../services/trading/risk/protection/tp_sl_management.service"
);

const TradingAccount = require(
  "../../models/trading/trading_account_model"
);

const TradingPosition = require(
  "../../models/trading/trading_position_model"
);

const TradingPositionProtection = require(
  "../../models/trading/trading_position_protection_model"
);

const TradingTransaction = require(
  "../../models/trading/trading_transaction_model"
);

const {
  calculateAccountSnapshot,
  buildReservedOrders,
} = require(
  "../../services/trading/calculations/account_calculation.service"
);

const marketStream = require(
  "../../websocket/binance_market_stream.service"
);

const {
  calculateAccountRiskSnapshot,
} = require(
  "../../services/trading/risk/account/account_risk.service"
);

const {
  calculateCrossLiquidationPrice,
} = require(
  "../../services/trading/risk/account/cross_liquidation_price.service"
);

const {
  closeTrade,
} = require(
  "../../services/trading/positions/trade_close.service"
);

const {
  placeLimitOrder,
} = require(
  "../../services/trading/execuation/limit/limit_order.service"
);

const {
  cancelLimitOrder,
} = require(
  "../../services/trading/execuation/limit/cancel_limit_order.service"
);

const {
  modifyLimitOrder,
} = require(
  "../../services/trading/execuation/limit/modify_limit_order.service"
);

const TradingOrder = require(
  "../../models/trading/trading_order_model"
);

const TradingOrderFill = require(
  "../../models/trading/trading_order_fill_model"
);

const Register = require(
  "../../models/auth/register.model"
);

const TradingIdempotency = require(
  "../../models/trading/trading_idempotency_model"
);


const sequelize = require("../../config/db");


const getAuthenticatedTradingUid = async (userId) => {
  const user = await Register.findByPk(userId, {
    attributes: ["id", "trading_uid"],
  });

  if (!user || !user.trading_uid) {
    return null;
  }

  return user.trading_uid;
};



const getMarketOrderIdempotencyStatus = async (req, res) => {
  try {
    const accountId = await getAuthenticatedTradingUid(req.auth.userId);
    if (!accountId) {
  return res.status(403).json({
    success: false,
    message: "Trading account not found for this user",
  });
}
    const idempotencyKey = String(req.params.idempotencyKey || "")
      .trim()
      .toLowerCase();

    if (
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        idempotencyKey
      )
    ) {
      return res.status(400).json({
        success: false,
        message: "Invalid idempotency key",
      });
    }

    const record = await TradingIdempotency.findOne({
      where: {
        accountId,
        idempotencyKey,
      },
    });

    if (!record) {
      return res.status(200).json({
        success: true,
        status: "NOT_FOUND",
      });
    }

    return res.status(200).json({
      success: true,
      status: record.status,
      response:
        record.status === "COMPLETED" && record.response
          ? JSON.parse(record.response)
          : null,
      message:
        record.status === "FAILED"
          ? record.errorMessage
          : null,
    });
  } catch (error) {
    console.error("Market order idempotency status error:", error);

    return res.status(500).json({
      success: false,
      message: "Unable to check market order status",
    });
  }
};



const placeMarketOrder = async (req, res) => {
  try {
    const accountId = await getAuthenticatedTradingUid(req.auth.userId);

    if (!accountId) {
      return res.status(403).json({
        success: false,
        message: "Trading account not found for this user",
      });
    }

  
const result = await tradingEngine.placeMarketOrder({
  accountId,
  symbol: req.body.symbol,
  side: req.body.side,
  quantity: req.body.quantity,
  leverage: req.body.leverage,
  marginMode: req.body.marginMode,
  reduceOnly: req.body.reduceOnly,
  positionSide: req.body.positionSide ?? null,
  reversePosition: req.body.reversePosition ?? false,
  tradeId: req.body.tradeId,
  takeProfit: req.body.takeProfit,
  stopLoss: req.body.stopLoss,
  idempotencyKey: req.get("Idempotency-Key") ?? req.body.idempotencyKey,
});

    return res.status(201).json(result);
 
} catch (error) {
  console.error("❌ Place market order error:", error);

  let statusCode = 400;

  // Idempotency key reused with a different request
  if (
  error.message === "Idempotency key already used with a different order request" ||
  error.message === "This market order request is already being processed"
) {
  statusCode = 409;
}

  // Database / Sequelize errors
  else if (
    error.name?.startsWith("Sequelize") ||
    error.name === "TimeoutError" ||
    error.name === "ConnectionError"
  ) {
    statusCode = 500;
  }

  return res.status(statusCode).json({
    success: false,
    message:
      statusCode === 500
        ? "Internal server error while placing market order"
        : error.message,
  });
}
};

const updateTpSl = async (req, res) => {
  try {
    const accountId = await getAuthenticatedTradingUid(req.auth.userId);

    if (!accountId) {
      return res.status(403).json({
        success: false,
        message: "Trading account not found for this user",
      });
    }

   const result = await updateTradeTpSl({
  accountId,
  tradeId: req.params.tradeId,

  takeProfit: req.body.takeProfit,
  stopLoss: req.body.stopLoss,

  takeProfitOrderType: req.body.takeProfitOrderType,
  takeProfitLimitPrice: req.body.takeProfitLimitPrice,

  stopLossOrderType: req.body.stopLossOrderType,
  stopLossLimitPrice: req.body.stopLossLimitPrice,

  takeProfitTriggerSource: req.body.takeProfitTriggerSource,
  stopLossTriggerSource: req.body.stopLossTriggerSource,
});

    return res.status(200).json(result);
  } catch (error) {
    console.error("❌ Update TP/SL error:", error.message);

    return res.status(400).json({
      success: false,
      message: error.message,
    });
  }
};

const createPositionProtection = async (req, res) => {
  try {
    const accountId = await getAuthenticatedTradingUid(req.auth.userId);

    if (!accountId) {
      return res.status(403).json({
        success: false,
        message: "Trading account not found for this user",
      });
    }

    const result = await createAdditionalProtection({
      accountId,
      positionId: req.params.positionId,
      quantity: req.body.quantity,

      takeProfit: req.body.takeProfit,
      stopLoss: req.body.stopLoss,

      takeProfitOrderType: req.body.takeProfitOrderType,
      takeProfitLimitPrice: req.body.takeProfitLimitPrice,
      stopLossOrderType: req.body.stopLossOrderType,
      stopLossLimitPrice: req.body.stopLossLimitPrice,

      takeProfitTriggerSource: req.body.takeProfitTriggerSource,
      stopLossTriggerSource: req.body.stopLossTriggerSource,
    });

    return res.status(201).json(result);
  } catch (error) {
    console.error("Create protection error:", error);

    return res.status(400).json({
      success: false,
      message: error.message,
    });
  }
};

const modifyPositionProtection = async (req, res) => {
  try {
    const accountId = await getAuthenticatedTradingUid(req.auth.userId);

    if (!accountId) {
      return res.status(403).json({
        success: false,
        message: "Trading account not found for this user",
      });
    }

    const result = await updateAdditionalProtection({
      accountId,
      positionId: req.params.positionId,
      protectionId: req.params.protectionId,
      quantity: req.body.quantity,

      takeProfit: req.body.takeProfit,
      stopLoss: req.body.stopLoss,

      takeProfitOrderType: req.body.takeProfitOrderType,
      takeProfitLimitPrice: req.body.takeProfitLimitPrice,
      stopLossOrderType: req.body.stopLossOrderType,
      stopLossLimitPrice: req.body.stopLossLimitPrice,

      takeProfitTriggerSource: req.body.takeProfitTriggerSource,
      stopLossTriggerSource: req.body.stopLossTriggerSource,
    });

    return res.status(200).json(result);
  } catch (error) {
    console.error("Modify protection error:", error);

    return res.status(400).json({
      success: false,
      message: error.message,
    });
  }
};

const cancelPositionProtection = async (req, res) => {
  try {
    const accountId = await getAuthenticatedTradingUid(req.auth.userId);

    if (!accountId) {
      return res.status(403).json({
        success: false,
        message: "Trading account not found for this user",
      });
    }

    const result = await cancelAdditionalProtection({
      accountId,
      positionId: req.params.positionId,
      protectionId: req.params.protectionId,
    });

    return res.status(200).json(result);
  } catch (error) {
    console.error("Cancel protection error:", error);

    return res.status(400).json({
      success: false,
      message: error.message,
    });
  }
};



const getTradingAccount = async (req, res) => {
  try {
    const authenticatedAccountId =
      await getAuthenticatedTradingUid(req.auth.userId);

    if (!authenticatedAccountId) {
      return res.status(403).json({
        success: false,
        message: "Trading account not found for this user",
      });
    }

    const { accountId } = req.params;

    if (accountId !== authenticatedAccountId) {
      return res.status(403).json({
        success: false,
        message: "You are not authorized to access this account",
      });
    }

    const account = await TradingAccount.findOne({
      where: {
        accountId: authenticatedAccountId,
      },
      attributes: [
        "accountId",
        "currency",
        "balance",
        "availableBalance",
        "usedMargin",
        "realizedPnl",
        "totalFees",
        "status",
        "marginMode",
      ],
    });

    if (!account) {
      return res.status(404).json({
        success: false,
        message: "Trading account not found",
      });
    }

    // Fetch all open positions
const positions = await TradingPosition.findAll({
  where: {
    accountId: authenticatedAccountId,
    status: "OPEN",
  },
  attributes: [
    "marginMode",
    "margin",
    "unrealizedPnl",
    "status",
  ],
});

// Fetch active LIMIT orders
const activeLimitOrders = await TradingOrder.findAll({
  where: {
    accountId: authenticatedAccountId,
    orderType: "LIMIT",
    status: "OPEN",
  },
  attributes: [
    "id",
    "orderType",
    "status",
    "marginMode",
  ],
});

// Fetch margin reservations for active LIMIT orders
let marginTransactions = [];

if (activeLimitOrders.length > 0) {
  const orderIds = activeLimitOrders.map((order) => order.id);

  marginTransactions = await TradingTransaction.findAll({
    where: {
      accountId: authenticatedAccountId,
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
  });
}

// Build reserved order data
const reservedOrders = buildReservedOrders({
  orders: activeLimitOrders,
  marginTransactions,
});

// Calculate account margin snapshot
const marginSnapshot = calculateAccountSnapshot({
  account,
  positions,
  reservedOrders,
});

    return res.status(200).json({
  success: true,
  account: {
    ...account.toJSON(),
    marginSnapshot,
  },
});
  } catch (error) {
    console.error("❌ Get trading account error:", error.message);

    return res.status(400).json({
      success: false,
      message: error.message,
    });
  }
};


const switchMarginMode = async (req, res) => {
  const transaction = await sequelize.transaction();

  try {
    const authenticatedAccountId =
      await getAuthenticatedTradingUid(req.auth.userId);

    if (!authenticatedAccountId) {
      await transaction.rollback();

      return res.status(403).json({
        success: false,
        message: "Trading account not found for this user",
      });
    }

    const { accountId } = req.params;
    const { marginMode } = req.body;

    if (accountId !== authenticatedAccountId) {
      await transaction.rollback();

      return res.status(403).json({
        success: false,
        message: "You are not authorized to access this account",
      });
    }

    const normalizedMode = String(marginMode || "")
      .trim()
      .toUpperCase();

    if (!["CROSS", "ISOLATED"].includes(normalizedMode)) {
      await transaction.rollback();

      return res.status(400).json({
        success: false,
        message: "Invalid margin mode",
      });
    }

    const account = await TradingAccount.findOne({
      where: {
        accountId: authenticatedAccountId,
      },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });

    if (!account) {
      await transaction.rollback();

      return res.status(404).json({
        success: false,
        message: "Trading account not found",
      });
    }

    if (account.marginMode === normalizedMode) {
      await transaction.rollback();

      return res.status(400).json({
        success: false,
        message: `Account is already in ${normalizedMode} mode`,
      });
    }

    const openPositions = await TradingPosition.count({
      where: {
        accountId: authenticatedAccountId,
        status: "OPEN",
      },
      transaction,
    });

    if (openPositions > 0) {
      await transaction.rollback();

      return res.status(400).json({
        success: false,
        message: "Close all open positions before switching margin mode",
      });
    }

    const activeLimitOrders = await TradingOrder.count({
      where: {
        accountId: authenticatedAccountId,
        orderType: "LIMIT",
        status: "OPEN",
      },
      transaction,
    });

    if (activeLimitOrders > 0) {
      await transaction.rollback();

      return res.status(400).json({
        success: false,
        message: "Cancel all active LIMIT orders before switching margin mode",
      });
    }

    account.marginMode = normalizedMode;

    await account.save({ transaction });

    await transaction.commit();

    return res.status(200).json({
      success: true,
      message: `Margin mode switched to ${normalizedMode}`,
      marginMode: normalizedMode,
    });
  } catch (error) {
    if (!transaction.finished) {
      await transaction.rollback();
    }

    console.error("Switch margin mode error:", error.message);

    return res.status(500).json({
      success: false,
      message: "Unable to switch margin mode",
    });
  }
};



// const getOpenPositions = async (req, res) => {
//   try {
//     const authenticatedAccountId =
//       await getAuthenticatedTradingUid(req.auth.userId);

//     if (!authenticatedAccountId) {
//       return res.status(403).json({
//         success: false,
//         message: "Trading account not found for this user",
//       });
//     }

//     const { accountId } = req.params;

//     if (accountId !== authenticatedAccountId) {
//       return res.status(403).json({
//         success: false,
//         message: "You are not authorized to access this account",
//       });
//     }

//     const positions = await TradingPosition.findAll({
//       where: {
//         accountId: authenticatedAccountId,
//         status: "OPEN",
//       },
//       order: [["createdAt", "DESC"]],
//     });

//     const positionIds = positions.map((position) => position.id);

//     const protections = positionIds.length
//       ? await TradingPositionProtection.findAll({
//           where: {
//             positionId: positionIds,
//             status: "ACTIVE",
//           },
//           order: [["createdAt", "ASC"]],
//         })
//       : [];

//     const protectionsByPosition = new Map();

//     for (const protection of protections) {
//       const key = String(protection.positionId);

//       if (!protectionsByPosition.has(key)) {
//         protectionsByPosition.set(key, []);
//       }

//       protectionsByPosition.get(key).push(protection.toJSON());
//     }

//     const formattedPositions = positions.map((position) => {
//       const positionData = position.toJSON();

//       const activeProtections =
//         protectionsByPosition.get(String(position.id)) || [];

//       const allocatedQuantity = activeProtections.reduce(
//         (sum, protection) => sum + Number(protection.quantity || 0),
//         0
//       );

//       const totalQuantity = Number(position.quantity || 0);

//       const mainQuantity = Number(
//         Math.max(0, totalQuantity - allocatedQuantity).toFixed(8)
//       );

//       return {
//         ...positionData,

//         mainProtection: {
//           quantity: mainQuantity,
//           takeProfit: position.takeProfit,
//           stopLoss: position.stopLoss,

//           takeProfitOrderType: position.takeProfitOrderType,
//           takeProfitLimitPrice: position.takeProfitLimitPrice,
//           stopLossOrderType: position.stopLossOrderType,
//           stopLossLimitPrice: position.stopLossLimitPrice,

//           takeProfitTriggerSource: position.takeProfitTriggerSource,
//           stopLossTriggerSource: position.stopLossTriggerSource,
//         },

//         protections: activeProtections,
//       };
//     });

//     return res.status(200).json({
//       success: true,
//       positions: formattedPositions,
//     });
//   } catch (error) {
//     console.error("❌ Get open positions error:", error.message);

//     return res.status(400).json({
//       success: false,
//       message: error.message,
//     });
//   }
// };



const getOpenPositions = async (req, res) => {
  try {
    const authenticatedAccountId =
      await getAuthenticatedTradingUid(req.auth.userId);

    if (!authenticatedAccountId) {
      return res.status(403).json({
        success: false,
        message: "Trading account not found for this user",
      });
    }

    const { accountId } = req.params;

    if (accountId !== authenticatedAccountId) {
      return res.status(403).json({
        success: false,
        message: "You are not authorized to access this account",
      });
    }

    // --------------------------------------------------
    // 1. FETCH OPEN POSITIONS
    // --------------------------------------------------

    const positions = await TradingPosition.findAll({
      where: {
        accountId: authenticatedAccountId,
        status: "OPEN",
      },
      order: [["createdAt", "DESC"]],
    });

    // --------------------------------------------------
    // 2. FETCH ACTIVE PROTECTIONS
    // --------------------------------------------------

    const positionIds = positions.map((position) => position.id);

    const protections = positionIds.length
      ? await TradingPositionProtection.findAll({
          where: {
            positionId: positionIds,
            status: "ACTIVE",
          },
          order: [["createdAt", "ASC"]],
        })
      : [];

    const protectionsByPosition = new Map();

    for (const protection of protections) {
      const key = String(protection.positionId);

      if (!protectionsByPosition.has(key)) {
        protectionsByPosition.set(key, []);
      }

      protectionsByPosition.get(key).push(protection.toJSON());
    }

    // --------------------------------------------------
    // 3. CALCULATE CROSS LIQUIDATION PRICE
    // --------------------------------------------------

    const crossPositions = positions.filter(
      (position) =>
        String(position.marginMode).toUpperCase() === "CROSS"
    );

    let crossLiquidationPrices = {};

    if (crossPositions.length > 0) {
      const account = await TradingAccount.findOne({
        where: {
          accountId: authenticatedAccountId,
        },
      });

      if (!account) {
        throw new Error("Trading account not found");
      }

      // Get fresh mark prices for every CROSS symbol.
      const markPrices = {};

      const crossSymbols = [
        ...new Set(
          crossPositions.map((position) =>
            String(position.symbol).toUpperCase()
          )
        ),
      ];

      for (const symbol of crossSymbols) {
        const marketData = marketStream.getMarketData(symbol);

        if (
          !marketData ||
          !marketStream.isPriceFresh(symbol)
        ) {
          throw new Error(
            `Fresh market data unavailable for ${symbol}`
          );
        }

        const markPrice = Number(marketData.markPrice);

        if (!Number.isFinite(markPrice) || markPrice <= 0) {
          throw new Error(`Invalid mark price for ${symbol}`);
        }

        markPrices[symbol] = markPrice;
      }

      // Fetch active LIMIT orders, including partially filled.
      const activeLimitOrders = await TradingOrder.findAll({
        where: {
          accountId: authenticatedAccountId,
          orderType: "LIMIT",
          status: ["OPEN", "PARTIALLY_FILLED"],
        },
        attributes: [
          "id",
          "orderType",
          "status",
          "marginMode",
        ],
      });

      let marginTransactions = [];

      if (activeLimitOrders.length > 0) {
        const orderIds = activeLimitOrders.map((order) => order.id);

        marginTransactions = await TradingTransaction.findAll({
          where: {
            accountId: authenticatedAccountId,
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
        });
      }

      const reservedOrders = buildReservedOrders({
        orders: activeLimitOrders,
        marginTransactions,
      });

      // Use existing centralized account risk calculation.
      const accountRisk = await calculateAccountRiskSnapshot({
        account,
        positions,
        reservedOrders,
        markPrices,
      });

      console.log("========== CROSS LIQUIDATION DEBUG ==========");
console.log("Account Balance:", account.balance);
console.log("Cross Pool Equity:", accountRisk.crossRisk.crossPoolEquity);
console.log("Mark Prices:", markPrices);

console.log(
  "CROSS Positions:",
  accountRisk.positions.filter(
    (position) => position.marginMode === "CROSS"
  ).map((position) => ({
    symbol: position.symbol,
    side: position.side,
    quantity: position.quantity,
    entryPrice: position.entryPrice,
    maintenanceMargin: position.maintenanceMargin,
    unrealizedPnl: position.unrealizedPnl,
  }))
);

console.log("=============================================");

      // Calculate one shared liquidation price per CROSS symbol.
      for (const symbol of crossSymbols) {
        crossLiquidationPrices[symbol] =
          await calculateCrossLiquidationPrice({
            symbol,
            crossPositions: accountRisk.positions.filter(
              (position) => position.marginMode === "CROSS"
            ),
            crossPoolEquity: accountRisk.crossRisk.crossPoolEquity,
            markPrices,
          });
      }
    }

    // --------------------------------------------------
    // 4. FORMAT POSITIONS
    // --------------------------------------------------

    const formattedPositions = positions.map((position) => {
      const positionData = position.toJSON();

      const activeProtections =
        protectionsByPosition.get(String(position.id)) || [];

      const allocatedQuantity = activeProtections.reduce(
        (sum, protection) =>
          sum + Number(protection.quantity || 0),
        0
      );

      const totalQuantity = Number(position.quantity || 0);

      const mainQuantity = Number(
        Math.max(0, totalQuantity - allocatedQuantity).toFixed(8)
      );

      const isCross =
        String(position.marginMode).toUpperCase() === "CROSS";

      return {
        ...positionData,

        liquidationPrice: isCross
          ? crossLiquidationPrices[
              String(position.symbol).toUpperCase()
            ] ?? null
          : positionData.liquidationPrice,

        mainProtection: {
          quantity: mainQuantity,
          takeProfit: position.takeProfit,
          stopLoss: position.stopLoss,

          takeProfitOrderType: position.takeProfitOrderType,
          takeProfitLimitPrice: position.takeProfitLimitPrice,
          stopLossOrderType: position.stopLossOrderType,
          stopLossLimitPrice: position.stopLossLimitPrice,

          takeProfitTriggerSource: position.takeProfitTriggerSource,
          stopLossTriggerSource: position.stopLossTriggerSource,
        },

        protections: activeProtections,
      };
    });

    return res.status(200).json({
      success: true,
      positions: formattedPositions,
    });
  } catch (error) {
    console.error("❌ Get open positions error:", error.message);

    return res.status(400).json({
      success: false,
      message: error.message,
    });
  }
};



const closePosition = async (req, res) => {
  try {
    const accountId = await getAuthenticatedTradingUid(
      req.auth.userId
    );

    if (!accountId) {
      return res.status(403).json({
        success: false,
        message: "Trading account not found for this user",
      });
    }

    const {
      symbol,
      quantity,
      side,
      price,
    } = req.body;

    // ------------------------------------------
    // 1. PRICE EMPTY = MARKET PARTIAL CLOSE
    // ------------------------------------------

    const hasLimitPrice =
      price !== undefined &&
      price !== null &&
      String(price).trim() !== "";

    if (!hasLimitPrice) {
      const result = await closeTrade({
        accountId,
        symbol,
        tradeId: req.params.tradeId,
        quantity,
        side,
        orderType: "MARKET",
      });

      return res.status(200).json(result);
    }

    // ------------------------------------------
    // 2. PRICE PROVIDED = LIMIT PARTIAL CLOSE
    // ------------------------------------------

    const limitPrice = Number(price);

    if (!Number.isFinite(limitPrice) || limitPrice <= 0) {
      return res.status(400).json({
        success: false,
        message: "Limit price must be greater than 0",
      });
    }

    const normalizedSymbol = String(symbol || "")
      .trim()
      .toUpperCase();

    const position = await TradingPosition.findOne({
      where: {
        tradeId: req.params.tradeId,
        accountId,
        symbol: normalizedSymbol,
        status: "OPEN",
      },
    });

    if (!position) {
      return res.status(404).json({
        success: false,
        message: "Open position not found",
      });
    }

    const account = await TradingAccount.findOne({
      where: {
        accountId,
        status: "ACTIVE",
      },
      attributes: ["positionMode"],
    });

    if (!account) {
      return res.status(404).json({
        success: false,
        message: "Trading account not found",
      });
    }

    const positionMode = String(
      account.positionMode || "ONE_WAY"
    ).toUpperCase();

    const result = await placeLimitOrder({
      accountId,
      symbol: normalizedSymbol,
      side,
      quantity,
      price: limitPrice,

      leverage: position.leverage,
      marginMode: position.marginMode,

      reduceOnly: true,

      positionSide:
        positionMode === "HEDGE"
          ? position.side
          : null,

      idempotencyKey:
        req.get("Idempotency-Key") ||
        req.body.idempotencyKey ||
        require("crypto").randomUUID(),
    });

    return res.status(201).json(result);

  } catch (error) {
    console.error("❌ Close position error:", error);

    return res.status(400).json({
      success: false,
      message: error.message,
    });
  }
};





// const closePosition = async (req, res) => {
//   try {
//     const accountId = await getAuthenticatedTradingUid(req.auth.userId);

//     if (!accountId) {
//       return res.status(403).json({
//         success: false,
//         message: "Trading account not found for this user",
//       });
//     }

//    const result = await closeTrade({
//   accountId,
//   symbol: req.body.symbol,
//   tradeId: req.params.tradeId,
//   quantity: req.body.quantity,
//   side: req.body.side,
//   orderType: "MARKET",
// });

//     return res.status(200).json(result);
//   } catch (error) {
//     console.error("❌ Close position error:", error.message);

//     return res.status(400).json({
//       success: false,
//       message: error.message,
//     });
//   }
// };


//==========================================>>>>>>>>>>>

//----------Limit Order Controller------------------->>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>>



const placeLimitOrderController = async (req, res) => {
  try {
    const accountId = await getAuthenticatedTradingUid(req.auth.userId);

    if (!accountId) {
      return res.status(403).json({
        success: false,
        message: "Trading account not found for this user",
      });
    }

    const result = await placeLimitOrder({
      accountId,
      symbol: req.body.symbol,
      side: req.body.side,
      quantity: req.body.quantity,
      price: req.body.price,
      leverage: req.body.leverage,
      marginMode: req.body.marginMode,
      reduceOnly: req.body.reduceOnly,
       positionSide: req.body.positionSide ?? null,
      takeProfit: req.body.takeProfit,
      stopLoss: req.body.stopLoss,
       idempotencyKey: req.get("Idempotency-Key") ?? req.body.idempotencyKey,
    });

    return res.status(201).json(result);
  } catch (error) {
    console.error("❌ Place limit order error:", error.message);

    return res.status(400).json({
      success: false,
      message: error.message,
    });
  }
};



const getOpenLimitOrders = async (req, res) => {
  try {
    const authenticatedAccountId =
      await getAuthenticatedTradingUid(req.auth.userId);

    if (!authenticatedAccountId) {
      return res.status(403).json({
        success: false,
        message: "Trading account not found for this user",
      });
    }

    const { accountId } = req.params;

    if (accountId !== authenticatedAccountId) {
      return res.status(403).json({
        success: false,
        message: "You are not authorized to access this account",
      });
    }

    const orders = await TradingOrder.findAll({
      where: {
        accountId: authenticatedAccountId,
        orderType: "LIMIT",
        status: "OPEN",
      },
      order: [["createdAt", "DESC"]],
    });

    return res.status(200).json({
      success: true,
      orders,
    });
  } catch (error) {
    console.error(
      "❌ Get open limit orders error:",
      error.message
    );

    return res.status(400).json({
      success: false,
      message: error.message,
    });
  }
};


const getPositionMode = async (req, res) => {
  try {
    const authenticatedAccountId =
      await getAuthenticatedTradingUid(req.auth.userId);

    if (!authenticatedAccountId) {
      return res.status(403).json({
        success: false,
        message: "Trading account not found for this user",
      });
    }

    const { accountId } = req.params;

    if (accountId !== authenticatedAccountId) {
      return res.status(403).json({
        success: false,
        message: "You are not authorized to access this account",
      });
    }

    const account = await TradingAccount.findOne({
      where: {
        accountId: authenticatedAccountId,
      },
      attributes: ["accountId", "positionMode"],
    });

    if (!account) {
      return res.status(404).json({
        success: false,
        message: "Trading account not found",
      });
    }

    return res.status(200).json({
      success: true,
      positionMode: String(account.positionMode || "ONE_WAY").toUpperCase(),
    });
  } catch (error) {
    console.error("Get position mode error:", error);

    return res.status(500).json({
      success: false,
      message: "Unable to fetch position mode",
    });
  }
};


const checkPositionModeEligibility = async (req, res) => {
  try {
    const authenticatedAccountId =
      await getAuthenticatedTradingUid(req.auth.userId);

    if (!authenticatedAccountId) {
      return res.status(403).json({
        success: false,
        message: "Trading account not found for this user",
      });
    }

    const { accountId } = req.params;

    if (accountId !== authenticatedAccountId) {
      return res.status(403).json({
        success: false,
        message: "You are not authorized to access this account",
      });
    }

    const [openPositionsCount, openOrdersCount] = await Promise.all([
      TradingPosition.count({
        where: {
          accountId: authenticatedAccountId,
          status: "OPEN",
        },
      }),

      TradingOrder.count({
        where: {
          accountId: authenticatedAccountId,
          status: ["NEW", "OPEN", "PARTIALLY_FILLED"],
        },
      }),
    ]);

    const canChangePositionMode =
      openPositionsCount === 0 && openOrdersCount === 0;

    return res.status(200).json({
      success: true,
      canChangePositionMode,
      data: {
        openPositionsCount,
        openOrdersCount,
        hasOpenPositions: openPositionsCount > 0,
        hasOpenOrders: openOrdersCount > 0,
      },
      message: canChangePositionMode
        ? "Position mode can be changed"
        : "Close all open positions and orders before changing position mode",
    });

  } catch (error) {
    console.error("Position mode eligibility error:", error);

    return res.status(500).json({
      success: false,
      canChangePositionMode: false,
      message: "Unable to verify position mode eligibility",
    });
  }
};


const updatePositionMode = async (req, res) => {
  const transaction = await sequelize.transaction();

  try {
    const authenticatedAccountId =
      await getAuthenticatedTradingUid(req.auth.userId);

    if (!authenticatedAccountId) {
      await transaction.rollback();

      return res.status(403).json({
        success: false,
        message: "Trading account not found for this user",
      });
    }

    const { accountId } = req.params;

    if (accountId !== authenticatedAccountId) {
      await transaction.rollback();

      return res.status(403).json({
        success: false,
        message: "You are not authorized to access this account",
      });
    }

    const positionMode = String(
      req.body.positionMode || ""
    ).trim().toUpperCase();

    if (!["HEDGE", "ONE_WAY"].includes(positionMode)) {
      await transaction.rollback();

      return res.status(400).json({
        success: false,
        message: "Position mode must be HEDGE or ONE_WAY",
      });
    }

    // Lock account row to serialize mode changes with
    // market orders that use the same account lock.
    const account = await TradingAccount.findOne({
      where: {
        accountId: authenticatedAccountId,
      },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });

    if (!account) {
      await transaction.rollback();

      return res.status(404).json({
        success: false,
        message: "Trading account not found",
      });
    }

    if (account.status !== "ACTIVE") {
      await transaction.rollback();

      return res.status(400).json({
        success: false,
        message: "Trading account is not active",
      });
    }

    const currentMode = String(
      account.positionMode || "ONE_WAY"
    ).toUpperCase();

    if (currentMode === positionMode) {
      await transaction.commit();

      return res.status(200).json({
        success: true,
        changed: false,
        positionMode: currentMode,
        message: "Position mode is already selected",
      });
    }

    const [openPositionsCount, openOrdersCount] =
      await Promise.all([
        TradingPosition.count({
          where: {
            accountId: authenticatedAccountId,
            status: "OPEN",
          },
          transaction,
        }),

        TradingOrder.count({
          where: {
            accountId: authenticatedAccountId,
            status: ["NEW", "OPEN", "PARTIALLY_FILLED"],
          },
          transaction,
        }),
      ]);

    if (openPositionsCount > 0 || openOrdersCount > 0) {
      await transaction.rollback();

      return res.status(409).json({
        success: false,
        changed: false,
        canChangePositionMode: false,
        data: {
          openPositionsCount,
          openOrdersCount,
        },
        message:
          "Close all open positions and orders before changing position mode",
      });
    }

    await account.update(
      {
        positionMode,
      },
      {
        transaction,
      }
    );

    await transaction.commit();

    return res.status(200).json({
      success: true,
      changed: true,
      positionMode,
      message: `Position mode changed to ${positionMode}`,
    });
  } catch (error) {
    if (!transaction.finished) {
      await transaction.rollback();
    }

    console.error("Update position mode error:", error);

    return res.status(500).json({
      success: false,
      message: "Unable to update position mode",
    });
  }
};



const cancelLimitOrderController = async (req, res) => {
  try {
    const accountId = await getAuthenticatedTradingUid(req.auth.userId);

    if (!accountId) {
      return res.status(403).json({
        success: false,
        message: "Trading account not found for this user",
      });
    }

    const result = await cancelLimitOrder({
      accountId,
      tradeId: req.params.tradeId,
    });

    return res.status(200).json(result);
  } catch (error) {
    console.error("❌ Cancel limit order error:", error.message);

    return res.status(400).json({
      success: false,
      message: error.message,
    });
  }
};





const modifyLimitOrderController = async (req, res) => {
  try {
    const accountId = await getAuthenticatedTradingUid(req.auth.userId);

    if (!accountId) {
      return res.status(403).json({
        success: false,
        message: "Trading account not found for this user",
      });
    }

    const result = await modifyLimitOrder({
      accountId,
      tradeId: req.params.tradeId,
      price: req.body.price,
      quantity: req.body.quantity,
      takeProfit: req.body.takeProfit,
      stopLoss: req.body.stopLoss,
    });

    return res.status(200).json(result);
  } catch (error) {
    console.error("❌ Modify limit order error:", error.message);

    return res.status(400).json({
      success: false,
      message: error.message,
    });
  }
};

//--------------------------------------------------------------------histiry section




const getOrderHistory = async (req, res) => {
  try {
    const authenticatedAccountId =
      await getAuthenticatedTradingUid(req.auth.userId);

    if (!authenticatedAccountId) {
      return res.status(403).json({
        success: false,
        message: "Trading account not found for this user",
      });
    }

    const { accountId } = req.params;

    if (accountId !== authenticatedAccountId) {
      return res.status(403).json({
        success: false,
        message: "You are not authorized to access this account",
      });
    }

    const {
      page = 1,
      limit = 20,
      symbol,
      side,
      orderType,
      status,
    } = req.query;

    const pageNumber = Number(page);
    const pageSize = Number(limit);

    if (
      !Number.isInteger(pageNumber) ||
      pageNumber < 1 ||
      !Number.isInteger(pageSize) ||
      pageSize < 1 ||
      pageSize > 100
    ) {
      return res.status(400).json({
        success: false,
        message: "Invalid page or limit. Limit must be between 1 and 100.",
      });
    }

    const where = {
      accountId: authenticatedAccountId,
    };

    if (symbol) {
      where.symbol = String(symbol).toUpperCase();
    }

    if (side) {
      const normalizedSide = String(side).toUpperCase();

      if (!["BUY", "SELL"].includes(normalizedSide)) {
        return res.status(400).json({
          success: false,
          message: "Side must be BUY or SELL",
        });
      }

      where.side = normalizedSide;
    }

    if (orderType) {
      const normalizedType = String(orderType).toUpperCase();

      const allowedTypes = [
        "MARKET",
        "LIMIT",
        "STOP",
        "STOP_MARKET",
        "TAKE_PROFIT",
        "TAKE_PROFIT_MARKET",
      ];

      if (!allowedTypes.includes(normalizedType)) {
        return res.status(400).json({
          success: false,
          message: "Invalid order type",
        });
      }

      where.orderType = normalizedType;
    }

    if (status) {
      const normalizedStatus = String(status).toUpperCase();

      const allowedStatuses = [
        "NEW",
        "OPEN",
        "PARTIALLY_FILLED",
        "FILLED",
        "CANCELLED",
        "REJECTED",
        "EXPIRED",
      ];

      if (!allowedStatuses.includes(normalizedStatus)) {
        return res.status(400).json({
          success: false,
          message: "Invalid order status",
        });
      }

      where.status = normalizedStatus;
    } else {
      where.status = [
        "FILLED",
        "CANCELLED",
        "REJECTED",
        "EXPIRED",
      ];
    }

    const { count, rows } = await TradingOrder.findAndCountAll({
      where,
      order: [["createdAt", "DESC"]],
      limit: pageSize,
      offset: (pageNumber - 1) * pageSize,
    });

    return res.status(200).json({
      success: true,
      orders: rows,
      pagination: {
        page: pageNumber,
        limit: pageSize,
        total: count,
        totalPages: Math.ceil(count / pageSize),
      },
    });
  } catch (error) {
    console.error("Get order history error:", error.message);

    return res.status(500).json({
      success: false,
      message: "Failed to fetch order history",
    });
  }
};




const getTradingHistory = async (req, res) => {
  try {
    // Get trading UID from authenticated JWT user
    const authenticatedAccountId =
      await getAuthenticatedTradingUid(req.auth.userId);

    if (!authenticatedAccountId) {
      return res.status(403).json({
        success: false,
        message: "Trading account not found for this user",
      });
    }

    // Verify requested account belongs to logged-in user
    const { accountId } = req.params;

    if (accountId !== authenticatedAccountId) {
      return res.status(403).json({
        success: false,
        message: "You are not authorized to access this account",
      });
    }

    const {
      page = 1,
      limit = 20,
      symbol,
      side,
    } = req.query;

    const pageNumber = Number(page);
    const pageSize = Number(limit);

    if (
      !Number.isInteger(pageNumber) ||
      pageNumber < 1 ||
      !Number.isInteger(pageSize) ||
      pageSize < 1 ||
      pageSize > 100
    ) {
      return res.status(400).json({
        success: false,
        message: "Invalid page or limit. Limit must be between 1 and 100.",
      });
    }

    const where = {
      accountId: authenticatedAccountId,
    };

    if (symbol) {
      where.symbol = String(symbol).toUpperCase();
    }

    if (side) {
      const normalizedSide = String(side).toUpperCase();

      if (!["BUY", "SELL"].includes(normalizedSide)) {
        return res.status(400).json({
          success: false,
          message: "Side must be BUY or SELL",
        });
      }

      where.side = normalizedSide;
    }

    const { count, rows } =
      await TradingOrderFill.findAndCountAll({
        where,
        order: [["createdAt", "DESC"]],
        limit: pageSize,
        offset: (pageNumber - 1) * pageSize,
      });

    return res.status(200).json({
      success: true,
      trades: rows,
      pagination: {
        page: pageNumber,
        limit: pageSize,
        total: count,
        totalPages: Math.ceil(count / pageSize),
      },
    });
  } catch (error) {
    console.error("Get trading history error:", error.message);

    return res.status(500).json({
      success: false,
      message: "Failed to fetch trading history",
    });
  }
};





const getPositionHistory = async (req, res) => {
  try {
    // Get trading UID from authenticated JWT user
    const authenticatedAccountId =
      await getAuthenticatedTradingUid(req.auth.userId);

    if (!authenticatedAccountId) {
      return res.status(403).json({
        success: false,
        message: "Trading account not found for this user",
      });
    }

    // Verify requested account belongs to logged-in user
    const { accountId } = req.params;

    if (accountId !== authenticatedAccountId) {
      return res.status(403).json({
        success: false,
        message: "You are not authorized to access this account",
      });
    }

    const {
      page = 1,
      limit = 20,
      symbol,
      side,
    } = req.query;

    const pageNumber = Number(page);
    const pageSize = Number(limit);

    if (
      !Number.isInteger(pageNumber) ||
      pageNumber < 1 ||
      !Number.isInteger(pageSize) ||
      pageSize < 1 ||
      pageSize > 100
    ) {
      return res.status(400).json({
        success: false,
        message:
          "Invalid page or limit. Limit must be between 1 and 100.",
      });
    }

    // Only closed positions of authenticated account
    const where = {
      accountId: authenticatedAccountId,
      status: "CLOSED",
    };

    // Optional symbol filter
    if (symbol) {
      where.symbol = String(symbol).trim().toUpperCase();
    }

    // Optional position-side filter
    if (side) {
      const normalizedSide = String(side).trim().toUpperCase();

      if (!["LONG", "SHORT"].includes(normalizedSide)) {
        return res.status(400).json({
          success: false,
          message: "Side must be LONG or SHORT",
        });
      }

      where.side = normalizedSide;
    }

    // Fetch paginated closed positions
    const { count, rows } = await TradingPosition.findAndCountAll({
      where,
      order: [
        ["updatedAt", "DESC"],
        ["id", "DESC"],
      ],
      limit: pageSize,
      offset: (pageNumber - 1) * pageSize,
    });

    const positionIds = rows.map((position) => position.id);

    // Fetch closing fills only for authenticated account
    const closingFills = positionIds.length
      ? await TradingOrderFill.findAll({
          where: {
            accountId: authenticatedAccountId,
            positionId: positionIds,
          },
          include: [
            {
              model: TradingOrder,
              as: "order",
              required: true,
              attributes: [],
              where: {
                reduceOnly: true,
                status: "FILLED",
              },
            },
          ],
          order: [
            ["createdAt", "ASC"],
            ["id", "ASC"],
          ],
        })
      : [];

    // Group closing fills by position ID
    const fillsByPosition = new Map();

    for (const fill of closingFills) {
      const key = String(fill.positionId);

      if (!fillsByPosition.has(key)) {
        fillsByPosition.set(key, []);
      }

      fillsByPosition.get(key).push(fill);
    }

    // Add exit price and closing timestamp
    const positions = rows.map((position) => {
      const positionData = position.toJSON();

      const fills =
        fillsByPosition.get(String(position.id)) || [];

      const totalClosedQuantity = fills.reduce(
        (sum, fill) => sum + Number(fill.quantity),
        0
      );

      const totalClosingValue = fills.reduce(
        (sum, fill) =>
          sum + Number(fill.quantity) * Number(fill.price),
        0
      );

      const lastClosingFill =
        fills.length > 0 ? fills[fills.length - 1] : null;

      const exitPrice =
        totalClosedQuantity > 0
          ? Number(
              (totalClosingValue / totalClosedQuantity).toFixed(8)
            )
          : null;

      return {
        ...positionData,
        exitPrice,
        closedAt: lastClosingFill
          ? lastClosingFill.createdAt
          : null,
      };
    });

    return res.status(200).json({
      success: true,
      positions,
      pagination: {
        page: pageNumber,
        limit: pageSize,
        total: count,
        totalPages: Math.ceil(count / pageSize),
      },
    });
  } catch (error) {
    console.error("Get position history error:", error);

    return res.status(500).json({
      success: false,
      message: "Failed to fetch position history",
    });
  }
};



module.exports = {
  getPositionMode,
  getMarketOrderIdempotencyStatus,
  placeMarketOrder,
  updateTpSl,
  getTradingAccount,
  getOpenPositions,
  closePosition,
  placeLimitOrderController,
  getOpenLimitOrders,
  cancelLimitOrderController,
  modifyLimitOrderController,
  getOrderHistory,
  getTradingHistory,
  getPositionHistory,
  checkPositionModeEligibility,
  updatePositionMode,
  createPositionProtection,
modifyPositionProtection,
cancelPositionProtection,
switchMarginMode,
};




