const crypto = require("crypto");

const {
  TradingAccount,
  TradingOrder,
  TradingTransaction,
  TradingPosition,
} = require("../../../../models/trading");

const BinancePair = require(
  "../../../../models/binance/binance_pair_model"
);

const marketStream = require(
  "../../../../websocket/binance_market_stream.service"
);

const sequelize = require("../../../../config/db");

const SymbolLeverageLimit = require(
  "../../../../models/binance/symbol_leverage_limit_model"
);

const FEE_RATE = Number(
  process.env.TRADING_FEE_RATE || 0.0004
);

const {
  toNumber,
  round,
  calculateNotional,
  calculateMargin,
  calculateFee,
} = require("../../calculations/trading_calculation.service");

// --------------------------------------------------
// Helpers
// --------------------------------------------------

// const toNumber = (value) => Number(value);

// const round = (value, decimals = 8) => {
//   return Number(Number(value).toFixed(decimals));
// };

// --------------------------------------------------
// Place Limit Order
// --------------------------------------------------

const placeLimitOrder = async ({
  accountId,
  symbol,
  side,
  quantity,
  price,
  leverage = 1,
  marginMode = "ISOLATED",
  reduceOnly = false,
  positionSide = null,
  takeProfit = null,
  stopLoss = null,
  idempotencyKey,
}) => {
  const transaction =
    await sequelize.transaction();


  try {
    // --------------------------------------------------
    // Normalize
    // --------------------------------------------------

    accountId =
      String(accountId || "").trim();

    symbol =
      String(symbol || "")
        .trim()
        .toUpperCase();

    side =
      String(side || "")
        .trim()
        .toUpperCase();

    quantity = toNumber(quantity);
    price = toNumber(price);
    leverage = toNumber(leverage);

    marginMode =
      String(marginMode || "ISOLATED")
        .trim()
        .toUpperCase();

    if (typeof reduceOnly === "string") {
      const normalizedReduceOnly = reduceOnly.trim().toLowerCase();

      if (["true", "1"].includes(normalizedReduceOnly)) {
        reduceOnly = true;
      } else if (["false", "0", ""].includes(normalizedReduceOnly)) {
        reduceOnly = false;
      } else {
        throw new Error("Invalid reduceOnly value");
      }
    } else if (typeof reduceOnly === "boolean") {
      // Already a valid boolean
    } else if (reduceOnly === 1) {
      reduceOnly = true;
    } else if (reduceOnly === 0 || reduceOnly == null) {
      reduceOnly = false;
    } else {
      throw new Error("Invalid reduceOnly value");
    }

    idempotencyKey = String(idempotencyKey || "")
      .trim()
      .toLowerCase();

    if (
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(
        idempotencyKey
      )
    ) {
      throw new Error("Valid UUID v4 idempotency key is required");
    }

    // --------------------------------------------------
    // Basic validation
    // --------------------------------------------------

    if (!accountId) {
      throw new Error(
        "Account ID is required"
      );
    }

    if (!symbol) {
      throw new Error(
        "Symbol is required"
      );
    }

    if (!["BUY", "SELL"].includes(side)) {
      throw new Error(
        "Side must be BUY or SELL"
      );
    }

    if (
      !Number.isFinite(quantity) ||
      quantity <= 0
    ) {
      throw new Error(
        "Quantity must be greater than 0"
      );
    }

    if (
      !Number.isFinite(price) ||
      price <= 0
    ) {
      throw new Error(
        "Limit price must be greater than 0"
      );
    }

    if (
      !Number.isFinite(leverage) ||
      leverage < 1
    ) {
      throw new Error("Invalid leverage");
    }

    const leverageLimit = await SymbolLeverageLimit.findOne({
      where: { symbol },
      transaction,
    });

    if (!leverageLimit) {
      throw new Error(`Leverage configuration not found for ${symbol}`);
    }

    const maxLeverage = Number(leverageLimit.maxLeverage);

    if (
      !Number.isFinite(maxLeverage) ||
      maxLeverage < 1
    ) {
      throw new Error(`Invalid leverage configuration for ${symbol}`);
    }

    if (leverage > maxLeverage) {
      throw new Error(
        `Maximum leverage for ${symbol} is ${maxLeverage}x`
      );
    }

    if (
      !["ISOLATED", "CROSS"].includes(
        marginMode
      )
    ) {
      throw new Error(
        "Margin mode must be ISOLATED or CROSS"
      );
    }

    // --------------------------------------------------
    // Lock trading account
    // --------------------------------------------------

    const account =
      await TradingAccount.findOne({
        where: {
          accountId,
        },
        transaction,
        lock: transaction.LOCK.UPDATE,
      });

    if (!account) {
      throw new Error(
        "Trading account not found"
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

    if (
      String(account.currency)
        .toUpperCase() !== "USDT"
    ) {
      throw new Error(
        "Trading account currency must be USDT"
      );
    }

    const positionMode = String(
      account.positionMode || ""
    ).trim().toUpperCase();

    if (!["ONE_WAY", "HEDGE"].includes(positionMode)) {
      throw new Error("Invalid account position mode");
    }

    if (positionMode === "ONE_WAY") {
      positionSide = null;
    }

    if (positionMode === "HEDGE") {
      positionSide = String(positionSide || "")
        .trim()
        .toUpperCase();

      if (!["LONG", "SHORT"].includes(positionSide)) {
        throw new Error(
          "Hedge mode requires positionSide LONG or SHORT"
        );
      }
    }

    // --------------------------------------------------
    // Validate Binance pair
    // --------------------------------------------------

    const pair =
      await BinancePair.findOne({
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



if (reduceOnly && (takeProfit !== null || stopLoss !== null)) {
  throw new Error(
    "TP/SL cannot be attached to a reduce-only order"
  );
}

    // --------------------------------------------------
    // Validate TP / SL
    // --------------------------------------------------

    if (takeProfit != null) {
      takeProfit =
        toNumber(takeProfit);

      if (
        !Number.isFinite(takeProfit) ||
        takeProfit <= 0
      ) {
        throw new Error(
          "Invalid take profit price"
        );
      }
    }

    if (stopLoss != null) {
      stopLoss =
        toNumber(stopLoss);

      if (
        !Number.isFinite(stopLoss) ||
        stopLoss <= 0
      ) {
        throw new Error(
          "Invalid stop loss price"
        );
      }
    }




    // --------------------------------------------------
    // Validate TP / SL direction
    // --------------------------------------------------

    const targetPositionSide =
      positionMode === "HEDGE"
        ? positionSide
        : side === "BUY"
          ? "LONG"
          : "SHORT";

    if (targetPositionSide === "LONG") {
      if (takeProfit != null && takeProfit <= price) {
        throw new Error(
          "LONG take profit must be above limit price"
        );
      }

      if (stopLoss != null && stopLoss >= price) {
        throw new Error(
          "LONG stop loss must be below limit price"
        );
      }
    }

    if (targetPositionSide === "SHORT") {
      if (takeProfit != null && takeProfit >= price) {
        throw new Error(
          "SHORT take profit must be below limit price"
        );
      }

      if (stopLoss != null && stopLoss <= price) {
        throw new Error(
          "SHORT stop loss must be above limit price"
        );
      }
    }

    const requestFingerprint = crypto
      .createHash("sha256")
      .update(
        JSON.stringify({
          accountId,
          symbol,
          side,
          quantity,
          price,
          leverage,
          marginMode,
          reduceOnly,
          positionSide,
          takeProfit,
          stopLoss,
        })
      )
      .digest("hex");

    const existingOrder = await TradingOrder.findOne({
      where: {
        accountId,
        idempotencyKey,
      },
      transaction,
    });

    if (existingOrder) {
      const savedData = existingOrder.idempotencyResponse;

      if (!savedData) {
        throw new Error("Duplicate order request is already being processed");
      }

      const savedResult =
        typeof savedData === "string"
          ? JSON.parse(savedData)
          : savedData;

      if (savedResult.requestFingerprint !== requestFingerprint) {
        throw new Error(
          "Idempotency key already used with a different order request"
        );
      }

      await transaction.rollback();
      return savedResult.response;
    }

  // --------------------------------------------------
// Validate existing position leverage and margin mode
// --------------------------------------------------

if (!reduceOnly) {
  let existingPosition = null;

  if (positionMode === "HEDGE") {
    const increasesExistingPosition =
      (side === "BUY" && positionSide === "LONG") ||
      (side === "SELL" && positionSide === "SHORT");

    if (increasesExistingPosition) {
      const positions = await TradingPosition.findAll({
        where: {
          accountId,
          symbol,
          side: positionSide,
          status: "OPEN",
        },
        transaction,
        lock: transaction.LOCK.UPDATE,
      });

      if (positions.length > 1) {
        throw new Error(
          `Multiple OPEN ${positionSide} positions found for ${symbol}`
        );
      }

      existingPosition = positions[0] || null;
    }
  } else {
    // ONE_WAY: reversal also uses the existing position's leverage.
    const positions = await TradingPosition.findAll({
      where: {
        accountId,
        symbol,
        status: "OPEN",
      },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });

    if (positions.length > 1) {
      throw new Error(
        `Multiple OPEN positions found for ${symbol}`
      );
    }

    existingPosition = positions[0] || null;
  }

  if (existingPosition) {
    const existingLeverage = Number(existingPosition.leverage);

    const existingMarginMode = String(
      existingPosition.marginMode || "ISOLATED"
    ).toUpperCase();

    if (leverage !== existingLeverage) {
      throw new Error(
        `Leverage must match existing position: ${existingLeverage}x`
      );
    }

    if (marginMode !== existingMarginMode) {
      throw new Error(
        `Margin mode must match existing position: ${existingMarginMode}`
      );
    }
  }
}

    // --------------------------------------------------
    // Validate REDUCE-ONLY position and pending quantity
    // --------------------------------------------------

    if (reduceOnly) {
      const positions = await TradingPosition.findAll({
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

      if (positions.length !== 1) {
        throw new Error(
          "Reduce-only requires exactly one matching OPEN position"
        );
      }

      const position = positions[0];

      const positionQuantity = Number(position.quantity);
      const closeSide =
        position.side === "LONG" ? "SELL" : "BUY";

      if (
        !Number.isFinite(positionQuantity) ||
        positionQuantity <= 0
      ) {
        throw new Error("Invalid position quantity");
      }

      if (side !== closeSide) {
        throw new Error(
          "Reduce-only order side does not match position closing side"
        );
      }

      const pendingOrders = await TradingOrder.findAll({
        where: {
          accountId,
          symbol,
          side,
          reduceOnly: true,
          status: ["OPEN", "PARTIALLY_FILLED"],
          ...(positionMode === "HEDGE"
            ? { positionSide }
            : {}),
        },
        attributes: ["quantity", "filledQuantity"],
        transaction,
      });

      const pendingQuantity = pendingOrders.reduce((total, order) => {
        const orderQuantity = Number(order.quantity);
        const filledQuantity = Number(order.filledQuantity || 0);

        if (
          !Number.isFinite(orderQuantity) ||
          orderQuantity <= 0 ||
          !Number.isFinite(filledQuantity) ||
          filledQuantity < 0 ||
          filledQuantity > orderQuantity
        ) {
          throw new Error("Invalid pending reduce-only order quantity");
        }

        return total + (orderQuantity - filledQuantity);
      }, 0);

      if (
        quantity + pendingQuantity >
        positionQuantity + 0.00000001
      ) {
        throw new Error(
          "Reduce-only orders exceed available position quantity"
        );
      }
    }




    const marketData =
      marketStream.getMarketData(symbol);

    if (!marketData) {
      throw new Error(
        `Market data unavailable for ${symbol}`
      );
    }

    const bidPrice =
      Number(
        marketData.bidPrice
      );

    const askPrice =
      Number(
        marketData.askPrice
      );

    if (
      !Number.isFinite(bidPrice) ||
      !Number.isFinite(askPrice)
    ) {
      throw new Error(
        `Live market price unavailable for ${symbol}`
      );
    }

    // --------------------------------------------------
    // Calculate reservation
    // --------------------------------------------------

    // const notional =
    //   quantity * price;

    // const margin =
    //   notional / leverage;

    // const fee =
    //   notional * FEE_RATE;

    const notional = calculateNotional(quantity, price);

    const margin = calculateMargin(notional, leverage);

    const fee = calculateFee(notional, FEE_RATE);

    // Reduce-only orders close existing positions.
    // They must not reserve additional margin.
    const totalRequired = reduceOnly ? 0 : margin;

    const oldBalance =
      toNumber(account.balance);

    const oldAvailableBalance =
      toNumber(
        account.availableBalance
      );

    const oldUsedMargin =
      toNumber(
        account.usedMargin
      );

    const oldTotalFees =
      toNumber(
        account.totalFees
      );

    if (
      !Number.isFinite(oldBalance) ||
      !Number.isFinite(oldAvailableBalance) ||
      !Number.isFinite(oldUsedMargin) ||
      oldUsedMargin < 0 ||
      !Number.isFinite(oldTotalFees) ||
      oldTotalFees < 0
    ) {
      throw new Error("Invalid trading account financial data");
    }

   if (
  totalRequired > 0 &&
  oldAvailableBalance < totalRequired
) {
  throw new Error(
    "Insufficient available balance"
  );
}

    // --------------------------------------------------
    // Create trade ID
    // --------------------------------------------------

    const tradeId =
      crypto.randomUUID();

    // --------------------------------------------------
    // Create LIMIT order
    // --------------------------------------------------

    const order =
      await TradingOrder.create(
        {
          tradeId,
          idempotencyKey,
          accountId,
          symbol,

          side,

          positionSide,

          orderType: "LIMIT",

          quantity,

          price,

          triggerPrice: null,

          leverage,

          marginMode,

          reduceOnly,

          takeProfit,

          stopLoss,

          status: "OPEN",

          filledQuantity: 0,

          averagePrice: null,

          fee: 0,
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
        availableBalance:
          round(
            oldAvailableBalance -
            totalRequired
          ),

        usedMargin:
          round(
            oldUsedMargin +
            totalRequired
          ),
      },
      {
        transaction,
      }
    );

    // --------------------------------------------------
    // MARGIN transaction
    // --------------------------------------------------

    await TradingTransaction.create(
      {
        accountId,

        type: "MARGIN",

        amount:
          -round(totalRequired),

        balanceBefore:
          oldBalance,

        balanceAfter:
          oldBalance,

        referenceType:
          "ORDER",

        referenceId:
          order.id,

        description: reduceOnly
          ? `No margin reserved for reduce-only LIMIT ${side} ${quantity} ${symbol}`
          : `Margin reserved for LIMIT ${side} ${quantity} ${symbol}`,
      },
      {
        transaction,
      }
    );



    // --------------------------------------------------
    // Commit
    // --------------------------------------------------

    const response = {
      success: true,

      message:
        "Limit order placed successfully",

      order: {
        id: order.id,
        tradeId: order.tradeId,

        accountId:
          order.accountId,

        symbol:
          order.symbol,

        side:
          order.side,

        positionSide:
          order.positionSide,

        orderType:
          order.orderType,

        quantity:
          order.quantity,

        price:
          order.price,

        leverage:
          order.leverage,

        marginMode:
          order.marginMode,

        reduceOnly:
          order.reduceOnly,

        takeProfit:
          order.takeProfit,

        stopLoss:
          order.stopLoss,

        status:
          order.status,

        filledQuantity:
          order.filledQuantity,

        averagePrice:
          order.averagePrice,

        fee:
          order.fee,
      },

      reservation: {
        notional:
          round(notional),

        margin:
          round(totalRequired),

        fee:
          round(fee),

        totalRequired:
          round(totalRequired),
      },

      account: {
        balance:
          round(oldBalance),

        availableBalance:
          round(
            oldAvailableBalance -
            totalRequired
          ),

        usedMargin:
          round(
            oldUsedMargin +
            totalRequired
          ),

        totalFees:
          round(oldTotalFees),
      },
    };

    await order.update(
      {
        idempotencyResponse: JSON.stringify({
          requestFingerprint,
          response,
        }),
      },
      { transaction }
    );

    await transaction.commit();

    const {
      checkOpenLimitOrders,
      syncLimitOrderSymbol,
    } = require("./limit_order_execution.service");

    // Sync subscription and immediately check marketable orders.
    try {
      await syncLimitOrderSymbol(symbol);
      await checkOpenLimitOrders(symbol);
    } catch (executionError) {
      console.error(
        `❌ LIMIT ORDER POST-COMMIT PROCESSING FAILED | orderId=${order.id}`,
        executionError.message
      );
    }
    console.log(
      `🟡 LIMIT ORDER CREATED | ${side} ${quantity} ${symbol} @ ${price} | tradeId=${tradeId}`
    );

    return response;


  } catch (error) {
    if (!transaction.finished) {
      await transaction.rollback();
    }

    console.error(
      "❌ Place limit order error:",
      error.message
    );

    throw error;
  }
};

module.exports = {
  placeLimitOrder,
};