const {
  round,
  toNumber,
  calculateNotional,
  calculateUnrealizedPnl,
} = require("../../calculations/trading_calculation.service");

const {
  calculatePositionRisk,
    getSymbolRiskTiers,
  validateRiskTiers,
} = require("../tiers/risk_tier.service");

// --------------------------------------------------
// Calculate Position Risk Snapshot
// --------------------------------------------------

// --------------------------------------------------
// Calculate ISOLATED Liquidation Price
// --------------------------------------------------

const calculateIsolatedLiquidationPrice = async ({
  side,
  entryPrice,
  quantity,
  margin,
  symbol,
  transaction = null,
}) => {
  const tiers = await getSymbolRiskTiers({
    symbol,
    transaction,
  });

  const validatedTiers = validateRiskTiers(tiers);

  for (const tier of validatedTiers) {
    const rate = tier.maintenanceMarginRate;
    const amount = tier.maintenanceAmount;

    let candidatePrice;

    if (side === "LONG") {
      candidatePrice =
        (quantity * entryPrice - margin - amount) /
        (quantity * (1 - rate));
    } else {
      candidatePrice =
        (quantity * entryPrice + margin + amount) /
        (quantity * (1 + rate));
    }

    if (!Number.isFinite(candidatePrice) || candidatePrice <= 0) {
      continue;
    }

    const candidateNotional = quantity * candidatePrice;

    const matchesTier =
      candidateNotional >= tier.notionalFloor &&
      (
        tier.notionalCap === null ||
        candidateNotional < tier.notionalCap
      );

    if (!matchesTier) {
      continue;
    }

    if (
      (side === "LONG" && candidatePrice >= entryPrice) ||
      (side === "SHORT" && candidatePrice <= entryPrice)
    ) {
      continue;
    }

    return round(candidatePrice);
  }

  return null;
};

const calculatePositionRiskSnapshot = async ({
  position,
  markPrice,
  transaction = null,
}) => {
  if (!position) {
    throw new Error("Position is required");
  }

  const symbol = String(position.symbol || "")
    .trim()
    .toUpperCase();

  const side = String(position.side || "")
    .trim()
    .toUpperCase();

  const marginMode = String(position.marginMode || "")
    .trim()
    .toUpperCase();

  const entryPrice = toNumber(position.entryPrice);
  const quantity = toNumber(position.quantity);
  const currentMarkPrice = toNumber(markPrice);
  const margin = toNumber(position.margin);
  const leverage = toNumber(position.leverage);

  // --------------------------------------------------
  // Validate Position Configuration
  // --------------------------------------------------

  if (
    !symbol ||
    !["LONG", "SHORT"].includes(side) ||
    !["CROSS", "ISOLATED"].includes(marginMode)
  ) {
    throw new Error("Invalid position configuration");
  }

  // --------------------------------------------------
  // Validate Financial Data
  // --------------------------------------------------

  if (
    !Number.isFinite(entryPrice) ||
    entryPrice <= 0 ||
    !Number.isFinite(quantity) ||
    quantity <= 0 ||
    !Number.isFinite(currentMarkPrice) ||
    currentMarkPrice <= 0 ||
    !Number.isFinite(margin) ||
    margin < 0 ||
    !Number.isFinite(leverage) ||
    leverage <= 0
  ) {
    throw new Error("Invalid position financial data");
  }

  // --------------------------------------------------
  // Calculate Notional
  // --------------------------------------------------

  const notional = calculateNotional(
    quantity,
    currentMarkPrice
  );

  // --------------------------------------------------
  // Calculate Unrealized PnL
  // --------------------------------------------------

  const unrealizedPnl = calculateUnrealizedPnl({
    side,
    entryPrice,
    markPrice: currentMarkPrice,
    quantity,
  });

  // --------------------------------------------------
  // Calculate Risk Tier & Maintenance Margin
  // --------------------------------------------------

  const risk = await calculatePositionRisk({
    symbol,
    notional,
    transaction,
  });

    // --------------------------------------------------
  // Calculate Liquidation Price
  // --------------------------------------------------

  const liquidationPrice =
    marginMode === "ISOLATED"
      ? await calculateIsolatedLiquidationPrice({
          side,
          entryPrice,
          quantity,
          margin,
          symbol,
          transaction,
        })
      : null;

  // --------------------------------------------------
  // Return Position Risk Snapshot
  // --------------------------------------------------

  return {
    positionId: position.id,
    tradeId: position.tradeId,
    accountId: String(position.accountId),

    symbol,
    side,
    marginMode,

    quantity: round(quantity),
    entryPrice: round(entryPrice),
    markPrice: round(currentMarkPrice),

    leverage: round(leverage),
    margin: round(margin),

    notional: round(notional),
    unrealizedPnl: round(unrealizedPnl),

    riskTier: risk.tier,
    maintenanceMarginRate: risk.maintenanceMarginRate,
    maintenanceAmount: risk.maintenanceAmount,
    maintenanceMargin: risk.maintenanceMargin,
    
    liquidationPrice,

    timestamp: Date.now(),
  };
};

module.exports = {
  calculatePositionRiskSnapshot,
};