const { TradingRiskTier } = require("../../../models/trading");

TradingRiskTier.findAll = async ({ where }) => {
  return [
    {
      symbol: "BTCUSDT",
      tier: 1,
      notionalFloor: 0,
      notionalCap: 10000,
      maintenanceMarginRate: 0.005,
      maintenanceAmount: 0,
      isActive: true,
    },
    {
      symbol: "BTCUSDT",
      tier: 2,
      notionalFloor: 10000,
      notionalCap: null,
      maintenanceMarginRate: 0.01,
      maintenanceAmount: 50,
      isActive: true,
    },
    {
      symbol: "ETHUSDT",
      tier: 1,
      notionalFloor: 0,
      notionalCap: null,
      maintenanceMarginRate: 0.005,
      maintenanceAmount: 0,
      isActive: true,
    },
  ].filter(
  (tier) =>
    tier.isActive &&
    tier.symbol === where.symbol
);
};
const assert = require("assert");

const {
  calculateAccountRiskSnapshot,
} = require("./account_risk.service");

const account = {
  id: 1,
  balance: 10000,
  realizedPnl: 0,
  totalFees: 0,
};

const positions = [
  {
    id: 1,
    tradeId: "T1",
    accountId: 1,
    symbol: "BTCUSDT",
    side: "LONG",
    quantity: 0.1,
    entryPrice: 90000,
    markPrice: 95000,
    leverage: 10,
    marginMode: "CROSS",
    margin: 900,
    unrealizedPnl: 0,
    status: "OPEN",
  },
  {
    id: 2,
    tradeId: "T2",
    accountId: 1,
    symbol: "ETHUSDT",
    side: "LONG",
    quantity: 1,
    entryPrice: 3000,
    markPrice: 3200,
    leverage: 5,
    marginMode: "ISOLATED",
    margin: 600,
    unrealizedPnl: 0,
    status: "OPEN",
  },
];

const reservedOrders = [];

const markPrices = {
  BTCUSDT: 95000,
  ETHUSDT: 3200,
};

const runTests = async () => {
  try {
    const result = await calculateAccountRiskSnapshot({
      account,
      positions,
      reservedOrders,
      markPrices,
    });

    assert.strictEqual(result.crossRisk.positionCount, 1);
    assert.strictEqual(result.isolatedRisk.positionCount, 1);

    assert.strictEqual(
      result.crossRisk.maintenanceMargin,
      result.positions
        .filter((p) => p.marginMode === "CROSS")
        .reduce((sum, p) => sum + p.maintenanceMargin, 0)
    );

    assert.strictEqual(
      result.crossRisk.liquidationRequired,
      result.crossRisk.crossPoolEquity <=
        result.crossRisk.maintenanceMargin
    );

    assert.strictEqual(result.positions.length, 2);

    console.log("Account Risk Service result:");
    console.log(JSON.stringify(result, null, 2));

    console.log("\nAll Account Risk tests passed.");
  } catch (error) {
    console.error("Account Risk test failed:", error.message);
    process.exitCode = 1;
  }
};

runTests();
