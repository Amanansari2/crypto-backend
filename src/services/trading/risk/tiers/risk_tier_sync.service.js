
const sequelize = require("../../../../config/db");
const { QueryTypes, Op } = require("sequelize");

const TradingRiskTier = require("../../../../models/trading/trading_risk_tier_model");

const {
  getBinanceRiskBrackets,
} = require("./binance_risk_tier.service");

const {
  getExchangeInfo,
} = require("../../../binance/binanceCache");

const syncRiskTiers = async () => {
  console.log("Starting Binance Risk Tier Sync...");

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

  const activeSymbols = new Set(
    exchangeInfo.symbols
      .filter(
        (item) =>
          item.status === "TRADING" &&
          item.contractType === "PERPETUAL" &&
          item.quoteAsset === "USDT"
      )
      .map((item) => item.symbol)
  );

  const eligibleSymbols = [...supportedSet].filter(
    (symbol) => activeSymbols.has(symbol)
  );

  const riskMap = new Map(
    riskData.map((item) => [item.symbol, item])
  );

  const missingSymbols = eligibleSymbols.filter(
    (symbol) => !riskMap.has(symbol)
  );

  if (missingSymbols.length) {
    throw new Error(
      `Risk brackets missing for: ${missingSymbols.join(", ")}`
    );
  }

  const rows = [];

  for (const symbol of eligibleSymbols) {
    const item = riskMap.get(symbol);

    for (const bracket of item.brackets) {
      rows.push({
        symbol,
        tier: bracket.bracket,
        notionalFloor: bracket.notionalFloor,
        notionalCap: bracket.notionalCap,
        maintenanceMarginRate: bracket.maintMarginRatio,
        maintenanceAmount: bracket.cum,
        isActive: true,
      });
    }
  }

  await sequelize.transaction(async (transaction) => {
    await TradingRiskTier.destroy({
      where: {
        symbol: { [Op.in]: eligibleSymbols },
      },
      transaction,
    });

    for (let i = 0; i < rows.length; i += 500) {
      await TradingRiskTier.bulkCreate(
        rows.slice(i, i + 500),
        { transaction }
      );
    }
  });

  console.log("Risk Tier Sync Completed.");
  console.log("Eligible symbols:", eligibleSymbols.length);
  console.log("Inserted risk tiers:", rows.length);

  return {
    symbols: eligibleSymbols.length,
    insertedTiers: rows.length,
  };
};

module.exports = { syncRiskTiers };
