
const { describe, it, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

// --------------------------------------------------
// Mock dependencies BEFORE loading Position Engine
// --------------------------------------------------

const modelsPath = require.resolve("../../../models/trading");
const calculationsPath = require.resolve("../calculations/trading_calculation.service");
const enginePath = require.resolve("./position_engine.service");

const originalModels = require.cache[modelsPath];
const originalCalculations = require.cache[calculationsPath];
const originalEngine = require.cache[enginePath];

let accountMode;
let positions;
let nextId;
let transaction;

const round = (value, decimals = 8) =>
  Number(Number(value).toFixed(decimals));

const toNumber = (value) => Number(value);

const calculateNotional = (quantity, price) =>
  round(quantity * price);

const calculateMargin = (notional, leverage) =>
  round(notional / leverage);


const calculateRealizedPnl = ({
  side,
  entryPrice,
  exitPrice,
  quantity,
}) => {
  const pnl =
    side === "LONG"
      ? (exitPrice - entryPrice) * quantity
      : (entryPrice - exitPrice) * quantity;

  return round(pnl);
};

const calculateReleasedMargin = ({
  oldMargin,
  closeQuantity,
  oldQuantity,
}) => {
  if (!oldQuantity) return 0;

  return round(
    oldMargin * (closeQuantity / oldQuantity)
  );
};

const mockCalculations = {
  round,
  toNumber,
  calculateNotional,
  calculateMargin,
  calculateRealizedPnl,
  calculateReleasedMargin,
};


const mockTradingAccount = {
  findOne: async () => ({
    accountId: "TEST_ACCOUNT",
    positionMode: accountMode,
  }),
};

const createPositionInstance = (data) => {
  const position = {
    id: nextId++,
    tradeId: `test-trade-${nextId}`,
    ...data,

    update: async function (updates) {
      Object.assign(this, updates);
      return this;
    },
  };

  positions.push(position);
  return position;
};

const mockTradingPosition = {
  findAll: async ({ where }) => {
    return positions.filter((position) => {
      if (position.accountId !== where.accountId) return false;
      if (position.symbol !== where.symbol) return false;
      if (position.status !== where.status) return false;

      if (
        where.side &&
        position.side !== where.side
      ) {
        return false;
      }

      return true;
    });
  },

  create: async (data) => createPositionInstance(data),
};

require.cache[modelsPath] = {
  id: modelsPath,
  filename: modelsPath,
  loaded: true,
  exports: {
    TradingAccount: mockTradingAccount,
    TradingPosition: mockTradingPosition,
  },
};

require.cache[calculationsPath] = {
  id: calculationsPath,
  filename: calculationsPath,
  loaded: true,
  exports: mockCalculations,
};

delete require.cache[enginePath];

const { applyPositionFill, 
reverseHedgePosition
} = require("./position_engine.service");

// --------------------------------------------------
// Test helpers
// --------------------------------------------------

const reset = (mode = "ONE_WAY") => {
  accountMode = mode;
  positions = [];
  nextId = 1;

  transaction = {
    LOCK: {
      UPDATE: "UPDATE",
    },
  };
};

const execute = (overrides = {}) => {
  return applyPositionFill({
    accountId: "TEST_ACCOUNT",
    symbol: "BTCUSDT",
    orderSide: "BUY",
    quantity: 1,
    price: 100,
    markPrice: 100,
    leverage: 10,
    marginMode: "ISOLATED",
    transaction,
    ...overrides,
  });
};

const seedPosition = ({
  side = "LONG",
  quantity = 1,
  entryPrice = 100,
  leverage = 10,
  marginMode = "ISOLATED",
} = {}) => {
  return createPositionInstance({
    accountId: "TEST_ACCOUNT",
    symbol: "BTCUSDT",
    side,
    quantity,
    entryPrice,
    markPrice: entryPrice,
    leverage,
    marginMode,
    margin: round((quantity * entryPrice) / leverage),
    unrealizedPnl: 0,
    realizedPnl: 0,
    status: "OPEN",
  });
};

const executeHedgeReverse = (overrides = {}) => {
  return reverseHedgePosition({
    accountId: "TEST_ACCOUNT",
    symbol: "BTCUSDT",
    positionSide: "LONG",
    price: 120,
    markPrice: 120,
    transaction,
    ...overrides,
  });
};

// --------------------------------------------------
// ONE-WAY MODE TESTS
// --------------------------------------------------

describe("Position Engine - ONE_WAY Mode", () => {
  beforeEach(() => reset("ONE_WAY"));

  it("opens a new LONG position with BUY", async () => {
    const result = await execute({
      orderSide: "BUY",
      quantity: 2,
      price: 100,
    });

    assert.equal(result.action, "OPENED");
    assert.equal(result.position.side, "LONG");
    assert.equal(Number(result.position.quantity), 2);
    assert.equal(result.additionalMargin, 20);
assert.equal(result.releasedMargin, 0);
assert.equal(result.netMarginChange, 20);
    assert.equal(positions.length, 1);
  });

  it("opens a new SHORT position with SELL", async () => {
    const result = await execute({
      orderSide: "SELL",
      quantity: 2,
      price: 100,
    });

    assert.equal(result.action, "OPENED");
    assert.equal(result.position.side, "SHORT");
    assert.equal(Number(result.position.quantity), 2);
  });

  it("increases an existing LONG position", async () => {
    seedPosition({
      side: "LONG",
      quantity: 2,
      entryPrice: 100,
    });

    const result = await execute({
      orderSide: "BUY",
      quantity: 2,
      price: 120,
    });

    assert.equal(result.additionalMargin, 24);
assert.equal(result.releasedMargin, 0);
assert.equal(result.netMarginChange, 24);
    assert.equal(result.action, "INCREASED");
    assert.equal(Number(result.position.quantity), 4);
    assert.equal(Number(result.position.entryPrice), 110);
  });

  it("partially reduces an existing LONG position", async () => {
    seedPosition({
      side: "LONG",
      quantity: 3,
      entryPrice: 100,
    });

    const result = await execute({
      orderSide: "SELL",
      quantity: 1,
      price: 110,
    });

    assert.equal(result.action, "REDUCED");
    assert.equal(Number(result.position.quantity), 2);
    assert.equal(result.realizedPnl, 10);
    assert.equal(result.releasedMargin, 10);
    assert.equal(result.additionalMargin, 0);
assert.equal(result.netMarginChange, -10);
    
  });

  it("fully closes an existing LONG position", async () => {
    seedPosition({
      side: "LONG",
      quantity: 2,
      entryPrice: 100,
    });

    const result = await execute({
      orderSide: "SELL",
      quantity: 2,
      price: 110,
    });

    assert.equal(result.action, "CLOSED");
    assert.equal(result.position.status, "CLOSED");
    assert.equal(Number(result.position.quantity), 0);
    assert.equal(result.realizedPnl, 20);
    assert.equal(result.additionalMargin, 0);
assert.equal(result.releasedMargin, 20);
assert.equal(result.netMarginChange, -20);
  });

  it("reverses LONG to SHORT when opposite order exceeds position", async () => {
    seedPosition({
      side: "LONG",
      quantity: 2,
      entryPrice: 100,
    });

    const result = await execute({
      orderSide: "SELL",
      quantity: 3,
      price: 90,
    });

    assert.equal(result.action, "REVERSED");
    assert.equal(result.closedPosition.status, "CLOSED");
    assert.equal(result.position.side, "SHORT");
    assert.equal(Number(result.position.quantity), 1);
    assert.equal(result.realizedPnl, -20);
    assert.equal(result.fillSegments.length, 2);
    assert.equal(result.additionalMargin, 9);
assert.equal(result.releasedMargin, 20);
assert.equal(result.netMarginChange, -11);
  });

  it("does not close the existing position when reverse TP/SL validation fails", async () => {
  const longPosition = seedPosition({
    side: "LONG",
    quantity: 2,
    entryPrice: 100,
  });

  await assert.rejects(
    execute({
      orderSide: "SELL",
      quantity: 3,
      price: 90,
      markPrice: 90,
      takeProfit: 95,
    }),
    /SHORT take profit must be below entry and current price/
  );

  // Existing position must remain unchanged.
  assert.equal(longPosition.status, "OPEN");
  assert.equal(Number(longPosition.quantity), 2);

  // No new SHORT position should be created.
  assert.equal(positions.length, 1);
});

  it("rejects multiple OPEN positions for the same account and symbol", async () => {
    seedPosition({ side: "LONG" });
    seedPosition({ side: "SHORT" });

    await assert.rejects(
      execute({ orderSide: "BUY" }),
      /Duplicate OPEN positions/
    );
  });

  it("rejects reduce-only orders that try to increase a position", async () => {
    seedPosition({ side: "LONG" });

    await assert.rejects(
      execute({
        orderSide: "BUY",
        quantity: 1,
        reduceOnly: true,
      }),
      /Reduce-only order cannot increase/
    );
  });

  it("rejects reduce-only orders that exceed position quantity without modifying it", async () => {
    const position = seedPosition({
      side: "LONG",
      quantity: 1,
    });

    await assert.rejects(
      execute({
        orderSide: "SELL",
        quantity: 2,
        reduceOnly: true,
      }),
      /Reduce-only/
    );

    // This assertion is important.
    // It should remain OPEN after a rejected order.
    assert.equal(position.status, "OPEN");
    assert.equal(Number(position.quantity), 1);
  });
});

// --------------------------------------------------
// HEDGE MODE TESTS
// --------------------------------------------------

describe("Position Engine - HEDGE Mode", () => {
  beforeEach(() => reset("HEDGE"));

  it("opens a LONG position with BUY + LONG", async () => {
    const result = await execute({
      orderSide: "BUY",
      positionSide: "LONG",
      quantity: 2,
    });

    assert.equal(result.action, "OPENED");
    assert.equal(result.position.side, "LONG");
  });

  it("opens a SHORT position with SELL + SHORT", async () => {
    const result = await execute({
      orderSide: "SELL",
      positionSide: "SHORT",
      quantity: 2,
    });

    assert.equal(result.action, "OPENED");
    assert.equal(result.position.side, "SHORT");
  });

  it("keeps LONG and SHORT positions independently", async () => {
    await execute({
      orderSide: "BUY",
      positionSide: "LONG",
      quantity: 2,
    });

    await execute({
      orderSide: "SELL",
      positionSide: "SHORT",
      quantity: 3,
    });

    assert.equal(positions.length, 2);

    const longPosition = positions.find(
      (position) => position.side === "LONG"
    );

    const shortPosition = positions.find(
      (position) => position.side === "SHORT"
    );

    assert.equal(Number(longPosition.quantity), 2);
    assert.equal(Number(shortPosition.quantity), 3);
  });

  it("increases only the selected Hedge position", async () => {
    seedPosition({ side: "LONG", quantity: 2 });
    seedPosition({ side: "SHORT", quantity: 3 });

    const result = await execute({
      orderSide: "BUY",
      positionSide: "LONG",
      quantity: 1,
    });

    assert.equal(result.action, "INCREASED");

    const longPosition = positions.find(
      (position) => position.side === "LONG"
    );

    const shortPosition = positions.find(
      (position) => position.side === "SHORT"
    );

    assert.equal(Number(longPosition.quantity), 3);
    assert.equal(Number(shortPosition.quantity), 3);
 assert.equal(result.additionalMargin, 10);
assert.equal(result.releasedMargin, 0);
assert.equal(result.netMarginChange, 10);
  });

  it("partially closes only the selected Hedge position", async () => {
    seedPosition({ side: "LONG", quantity: 3 });
    seedPosition({ side: "SHORT", quantity: 2 });

    const result = await execute({
      orderSide: "SELL",
      positionSide: "LONG",
      quantity: 1,
      price: 110,
    });

    assert.equal(result.action, "REDUCED");

    const longPosition = positions.find(
      (position) => position.side === "LONG"
    );

    const shortPosition = positions.find(
      (position) => position.side === "SHORT"
    );

    assert.equal(Number(longPosition.quantity), 2);
    assert.equal(Number(shortPosition.quantity), 2);
    assert.equal(shortPosition.status, "OPEN");
    assert.equal(result.additionalMargin, 0);
assert.equal(result.releasedMargin, 10);
assert.equal(result.netMarginChange, -10);
  });

  it("closes selected Hedge position without reversing", async () => {
    seedPosition({ side: "LONG", quantity: 2 });
    seedPosition({ side: "SHORT", quantity: 3 });

    const result = await execute({
      orderSide: "SELL",
      positionSide: "LONG",
      quantity: 2,
    });

    assert.equal(result.action, "CLOSED");
    assert.equal(result.position.side, "LONG");
    assert.equal(result.position.status, "CLOSED");
    assert.equal(result.additionalMargin, 0);
assert.equal(result.releasedMargin, 20);
assert.equal(result.netMarginChange, -20);

    const shortPosition = positions.find(
      (position) => position.side === "SHORT"
    );

    assert.equal(shortPosition.status, "OPEN");
    assert.equal(Number(shortPosition.quantity), 3);
  });

  it("rejects Hedge order without positionSide", async () => {
    await assert.rejects(
      execute({
        orderSide: "BUY",
      }),
      /Hedge Mode requires positionSide/
    );
  });

  it("rejects Hedge close quantity greater than selected position", async () => {
    const position = seedPosition({
      side: "LONG",
      quantity: 1,
    });

    await assert.rejects(
      execute({
        orderSide: "SELL",
        positionSide: "LONG",
        quantity: 2,
      }),
      /Hedge closing quantity cannot exceed/
    );

    assert.equal(position.status, "OPEN");
    assert.equal(Number(position.quantity), 1);
  });

  it("rejects opening the opposite side of a selected Hedge position incorrectly", async () => {
    seedPosition({
      side: "LONG",
      quantity: 1,
    });

    await assert.rejects(
      execute({
        orderSide: "BUY",
        positionSide: "SHORT",
      }),
      /No OPEN SHORT position exists/
    );
  });
});

// --------------------------------------------------
// VALIDATION TESTS
// --------------------------------------------------

describe("Position Engine - Validation", () => {
  beforeEach(() => reset("ONE_WAY"));

  it("rejects invalid order side", async () => {
    await assert.rejects(
      execute({ orderSide: "INVALID" }),
      /Order side must be BUY or SELL/
    );
  });

  it("rejects zero quantity", async () => {
    await assert.rejects(
      execute({ quantity: 0 }),
      /Invalid order quantity/
    );
  });

  it("rejects negative price", async () => {
    await assert.rejects(
      execute({ price: -100 }),
      /Invalid execution price/
    );
  });

  it("rejects missing transaction", async () => {
    await assert.rejects(
      applyPositionFill({
        accountId: "TEST_ACCOUNT",
        symbol: "BTCUSDT",
        orderSide: "BUY",
        quantity: 1,
        price: 100,
        leverage: 10,
      }),
      /Database transaction is required/
    );
  });
});


describe("Position Engine - HEDGE Reverse", () => {
  beforeEach(() => reset("HEDGE"));

  it("closes LONG and creates a new SHORT when opposite position does not exist", async () => {
    const longPosition = seedPosition({
      side: "LONG",
      quantity: 0.5,
      entryPrice: 60000,
    });

    const result = await executeHedgeReverse({
      price: 64000,

    });

    assert.equal(result.action, "HEDGE_REVERSED");
    assert.equal(longPosition.status, "CLOSED");
    assert.equal(longPosition.quantity, 0);

    assert.equal(result.position.side, "SHORT");
    assert.equal(Number(result.position.quantity), 0.5);
    assert.equal(Number(result.position.entryPrice), 64000);

    assert.equal(result.realizedPnl, 2000);
    assert.equal(result.fillSegments.length, 2);
    assert.equal(result.additionalMargin, 3200);
assert.equal(result.releasedMargin, 3000);
assert.equal(result.netMarginChange, 200);
  });

  it("increases existing SHORT with weighted average price", async () => {
    seedPosition({
      side: "LONG",
      quantity: 0.5,
      entryPrice: 60000,
    });

    const shortPosition = seedPosition({
      side: "SHORT",
      quantity: 0.3,
      entryPrice: 60000,
    });

    const result = await executeHedgeReverse({
      price: 64000,
    });

    assert.equal(result.action, "HEDGE_REVERSED");
    assert.equal(shortPosition.status, "OPEN");
    assert.equal(Number(shortPosition.quantity), 0.8);
    assert.equal(Number(shortPosition.entryPrice), 62500);
    assert.equal(result.position.id, shortPosition.id);
    assert.equal(result.additionalMargin, 3200);
assert.equal(result.releasedMargin, 3000);
assert.equal(result.netMarginChange, 200);
  });

  it("preserves existing opposite position TP and SL", async () => {
    seedPosition({
      side: "LONG",
      quantity: 0.5,
      entryPrice: 60000,
    });

    const shortPosition = seedPosition({
      side: "SHORT",
      quantity: 0.3,
      entryPrice: 60000,
    });

    shortPosition.takeProfit = 55000;
    shortPosition.stopLoss = 68000;

    await executeHedgeReverse({
      price: 64000,
       markPrice: 64000,
    });

    assert.equal(Number(shortPosition.takeProfit), 55000);
    assert.equal(Number(shortPosition.stopLoss), 68000);
  });

  it("rejects reverse when selected position does not exist", async () => {
    await assert.rejects(
      executeHedgeReverse(),
      /No OPEN LONG position exists/
    );

    assert.equal(positions.length, 0);
  });

  it("rejects reverse when opposite position has different leverage", async () => {
    seedPosition({
      side: "LONG",
      quantity: 0.5,
      leverage: 10,
    });

    const shortPosition = seedPosition({
      side: "SHORT",
      quantity: 0.3,
      leverage: 20,
    });

    await assert.rejects(
      executeHedgeReverse(),
      /different leverage or margin mode/
    );

    assert.equal(positions[0].status, "OPEN");
    assert.equal(Number(positions[0].quantity), 0.5);
    assert.equal(shortPosition.status, "OPEN");
    assert.equal(Number(shortPosition.quantity), 0.3);
  });

  it("rejects reverse in ONE_WAY mode", async () => {
    reset("ONE_WAY");

    seedPosition({
      side: "LONG",
      quantity: 0.5,
    });

    await assert.rejects(
      executeHedgeReverse(),
      /only available in HEDGE mode/
    );
  });

    it("does not modify positions when reverse TP/SL validation fails", async () => {
    const longPosition = seedPosition({
      side: "LONG",
      quantity: 0.5,
      entryPrice: 60000,
    });

    const shortPosition = seedPosition({
      side: "SHORT",
      quantity: 0.3,
      entryPrice: 60000,
    });

    // Invalid SHORT take profit:
    // SHORT TP must be below entry price and current market price.
    shortPosition.takeProfit = 65000;

    await assert.rejects(
      executeHedgeReverse({
        price: 64000,
        markPrice: 64000,
      }),
      /SHORT take profit must be below entry and current price/
    );

    // Neither position should be modified after validation failure.
    assert.equal(longPosition.status, "OPEN");
    assert.equal(Number(longPosition.quantity), 0.5);

    assert.equal(shortPosition.status, "OPEN");
    assert.equal(Number(shortPosition.quantity), 0.3);
  });
});


// --------------------------------------------------
// Restore original module cache after tests
// --------------------------------------------------

process.on("exit", () => {
  if (originalModels) {
    require.cache[modelsPath] = originalModels;
  } else {
    delete require.cache[modelsPath];
  }

  if (originalCalculations) {
    require.cache[calculationsPath] = originalCalculations;
  } else {
    delete require.cache[calculationsPath];
  }

  if (originalEngine) {
    require.cache[enginePath] = originalEngine;
  } else {
    delete require.cache[enginePath];
  }
});
