
const assert = require("assert");

const {
  validateRiskTiers,
  selectRiskTier,
  calculateMaintenanceMargin,
} = require("./risk_tier.service");
const tiers = [
  {
    tier: 1,
    notionalFloor: 0,
    notionalCap: 10000,
    maintenanceMarginRate: 0.005,
    maintenanceAmount: 0,
  },
  {
    tier: 2,
    notionalFloor: 10000,
    notionalCap: 50000,
    maintenanceMarginRate: 0.01,
    maintenanceAmount: 50,
  },
  {
    tier: 3,
    notionalFloor: 50000,
    notionalCap: null,
    maintenanceMarginRate: 0.02,
    maintenanceAmount: 550,
  },
];

const testCases = [
  { notional: 5000, tier: 1, margin: 25 },
  { notional: 10000, tier: 2, margin: 50 },
  { notional: 25000, tier: 2, margin: 200 },
  { notional: 50000, tier: 3, margin: 450 },
  { notional: 75000, tier: 3, margin: 950 },
];

validateRiskTiers(tiers);

for (const test of testCases) {
  const selected = selectRiskTier(tiers, test.notional);

  const margin = calculateMaintenanceMargin({
    notional: test.notional,
    maintenanceMarginRate: selected.maintenanceMarginRate,
    maintenanceAmount: selected.maintenanceAmount,
  });

  assert.strictEqual(selected.tier, test.tier);
  assert.strictEqual(margin, test.margin);

  console.log(
    `PASS: ${test.notional} USDT | Tier ${selected.tier} | MM ${margin} USDT`
  );
}


const invalidConfigurations = [
  {
    name: "Overlapping tiers",
    tiers: [
      {
        tier: 1,
        notionalFloor: 0,
        notionalCap: 10000,
        maintenanceMarginRate: 0.005,
        maintenanceAmount: 0,
      },
      {
        tier: 2,
        notionalFloor: 9000,
        notionalCap: null,
        maintenanceMarginRate: 0.01,
        maintenanceAmount: 50,
      },
    ],
  },
  {
    name: "Gap between tiers",
    tiers: [
      {
        tier: 1,
        notionalFloor: 0,
        notionalCap: 10000,
        maintenanceMarginRate: 0.005,
        maintenanceAmount: 0,
      },
      {
        tier: 2,
        notionalFloor: 12000,
        notionalCap: null,
        maintenanceMarginRate: 0.01,
        maintenanceAmount: 50,
      },
    ],
  },
  {
    name: "Incorrect maintenance amount",
    tiers: [
      {
        tier: 1,
        notionalFloor: 0,
        notionalCap: 10000,
        maintenanceMarginRate: 0.005,
        maintenanceAmount: 0,
      },
      {
        tier: 2,
        notionalFloor: 10000,
        notionalCap: null,
        maintenanceMarginRate: 0.01,
        maintenanceAmount: 100,
      },
    ],
  },
  {
    name: "Decreasing maintenance rate",
    tiers: [
      {
        tier: 1,
        notionalFloor: 0,
        notionalCap: 10000,
        maintenanceMarginRate: 0.01,
        maintenanceAmount: 0,
      },
      {
        tier: 2,
        notionalFloor: 10000,
        notionalCap: null,
        maintenanceMarginRate: 0.005,
        maintenanceAmount: 0,
      },
    ],
  },
];

for (const test of invalidConfigurations) {
  assert.throws(
    () => validateRiskTiers(test.tiers),
    undefined,
    `${test.name} should be rejected`
  );

  console.log(`PASS: ${test.name} rejected`);
}


console.log("\nAll Risk Tier tests passed!");



const sequelize = require("../../../config/db");
const TradingRiskTier = require("../../../models/trading/trading_risk_tier_model");
const {
  getSymbolRiskTiers,
} = require("./risk_tier.service");

async function testDatabaseIntegration() {
  try {
    await sequelize.authenticate();
    console.log("PASS: Database connection established");

    const tiers = await TradingRiskTier.findAll({
      where: {
        symbol: "BTCUSDT",
        isActive: true,
      },
    });

    if (tiers.length === 0) {
      console.log("PASS: No active BTCUSDT tiers found (expected)");
    }

    await assert.rejects(
      () => getSymbolRiskTiers({ symbol: "BTCUSDT" }),
      /No active risk tiers configured/
    );

    console.log("PASS: Service correctly rejects unconfigured symbol");
  } finally {
    await sequelize.close();
  }
}

testDatabaseIntegration()
  .catch((error) => {
    console.error("Database integration test failed:", error.message);
    process.exitCode = 1;
  });

