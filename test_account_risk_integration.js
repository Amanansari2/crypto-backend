
const {
  getAccountRiskSnapshot,
} = require("./src/services/trading/risk/account_risk_integration.service");

const sequelize = require("./src/config/db");

const runTest = async () => {
  const accountId = process.env.TEST_TRADING_ACCOUNT_ID;

  if (!accountId) {
    throw new Error("TEST_TRADING_ACCOUNT_ID is missing");
  }

  console.log("Testing Account Risk DB Integration...");

  const snapshot = await getAccountRiskSnapshot({
    accountId,
  });

  console.log("\nACCOUNT RISK SNAPSHOT:");
  console.dir(snapshot, {
    depth: null,
    colors: true,
  });

  console.log("\nDB integration test completed.");
};

runTest()
  .catch((error) => {
    console.error("\nDB INTEGRATION TEST FAILED:");
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await sequelize.close();
  });
