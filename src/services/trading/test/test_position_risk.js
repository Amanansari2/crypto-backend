
const assert = require("assert");

const TradingRiskTier = require("../../../models/trading/trading_risk_tier_model");

const {
  calculatePositionRiskSnapshot,
} = require("./position_risk.service");

// Mock risk tiers (DB ki zarurat nahi)
TradingRiskTier.findAll = async () => [
  {
    tier: 1,
    notionalFloor: "0",
    notionalCap: "10000",
    maintenanceMarginRate: "0.005",
    maintenanceAmount: "0",
  },
  {
    tier: 2,
    notionalFloor: "10000",
    notionalCap: null,
    maintenanceMarginRate: "0.01",
    maintenanceAmount: "50",
  },
];

const runTest = async () => {
  const position = {
    id: 1,
    tradeId: "TEST-001",
    accountId: "1001",
    symbol: "BTCUSDT",
    side: "LONG",
    marginMode: "ISOLATED",
    quantity: "0.1",
    entryPrice: "50000",
    leverage: "10",
    margin: "500",
  };

  const result = await calculatePositionRiskSnapshot({
    position,
    markPrice: 55000,
  });

  // Expected calculations
  assert.strictEqual(result.symbol, "BTCUSDT");
  assert.strictEqual(result.notional, 5500);
  assert.strictEqual(result.unrealizedPnl, 500);
  assert.strictEqual(result.riskTier, 1);
  assert.strictEqual(result.maintenanceMarginRate, 0.005);
  assert.strictEqual(result.maintenanceAmount, 0);
  assert.strictEqual(result.maintenanceMargin, 27.5);

    // Invalid position test
  await assert.rejects(
    calculatePositionRiskSnapshot({
      position: {
        ...position,
        side: "INVALID",
      },
      markPrice: 55000,
    }),
    /Invalid position configuration/
  );

  console.log("PASS: Invalid position rejected");

  // Invalid mark price test
  await assert.rejects(
    calculatePositionRiskSnapshot({
      position,
      markPrice: 0,
    }),
    /Invalid position financial data/
  );

  console.log("PASS: Invalid mark price rejected");

  console.log("PASS: Position Risk Snapshot");

    // SHORT position - Tier 2 test
  const shortPosition = {
    ...position,
    id: 2,
    tradeId: "TEST-002",
    side: "SHORT",
    quantity: "0.3",
    entryPrice: "60000",
    margin: "1000",
  };

  const shortResult = await calculatePositionRiskSnapshot({
    position: shortPosition,
    markPrice: 55000,
  });

  assert.strictEqual(shortResult.notional, 16500);
  assert.strictEqual(shortResult.unrealizedPnl, 1500);
  assert.strictEqual(shortResult.riskTier, 2);
  assert.strictEqual(shortResult.maintenanceMarginRate, 0.01);
  assert.strictEqual(shortResult.maintenanceAmount, 50);
  assert.strictEqual(shortResult.maintenanceMargin, 115);

  console.log("PASS: SHORT position - Tier 2");
  console.log(shortResult);
  console.log(result);
};

runTest().catch((error) => {
  console.error("FAIL:", error.message);
  process.exitCode = 1;
});
