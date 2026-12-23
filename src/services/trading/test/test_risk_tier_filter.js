const sequelize = require("../../../config/db");

const { QueryTypes } = require("sequelize");

const {
  getBinanceRiskBrackets,
} = require("./binance_risk_tier.service");

const {
  getExchangeInfo,
} = require("../../binance/binanceCache");

const runTest = async () => {
  console.log("Filtering supported Binance risk symbols...");

  const [riskData, exchangeInfo, supportedSymbols] =
    await Promise.all([
      getBinanceRiskBrackets(),
      getExchangeInfo(),
      sequelize.query(
        "SELECT symbol FROM symbol_leverage_limits",
        { type: QueryTypes.SELECT }
      ),
    ]);

  const supportedSet = new Set(
    supportedSymbols.map((item) => item.symbol)
  );

  const activeUsdtPerpetuals = new Set(
    exchangeInfo.symbols
      .filter(
        (item) =>
          item.status === "TRADING" &&
          item.contractType === "PERPETUAL" &&
          item.quoteAsset === "USDT"
      )
      .map((item) => item.symbol)
  );

  const eligible = riskData.filter(
    (item) =>
      supportedSet.has(item.symbol) &&
      activeUsdtPerpetuals.has(item.symbol)
  );

  console.log("Leverage table symbols:", supportedSet.size);
  console.log("Active USDT perpetuals:", activeUsdtPerpetuals.size);
  console.log("Eligible risk symbols:", eligible.length);

  console.log(
    "Total eligible brackets:",
    eligible.reduce(
      (total, item) => total + item.brackets.length,
      0
    )
  );

  console.log(
    "Missing risk data:",
    [...supportedSet].filter(
      (symbol) =>
        activeUsdtPerpetuals.has(symbol) &&
        !eligible.some((item) => item.symbol === symbol)
    )
  );

  console.log("Sample:", eligible.slice(0, 3));
};

runTest().catch((error) => {
  console.error("FILTER TEST FAILED:", error.message);
  process.exitCode = 1;
});