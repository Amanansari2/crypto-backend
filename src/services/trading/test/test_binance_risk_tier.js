
const {
  getBinanceRiskBrackets,
} = require("./binance_risk_tier.service");



const runTest = async () => {
  console.log("Testing Binance Risk Bracket API...");

  const data = await getBinanceRiskBrackets();

  console.log("Total symbols:", data.length);

  console.log(
    "Total brackets:",
    data.reduce((sum, item) => sum + item.brackets.length, 0)
  );

  console.log("BTCUSDT:", data.find((item) => item.symbol === "BTCUSDT"));
  console.log("ETHUSDT:", data.find((item) => item.symbol === "ETHUSDT"));

  console.log("\nBinance Risk Bracket API test completed.");
};

runTest().catch((error) => {
  console.error("\nAPI TEST FAILED:");
  console.error(error.message);
  process.exitCode = 1;
});