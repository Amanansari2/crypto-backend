
const {
  toNumber,
  round,
} = require("../../calculations/trading_calculation.service");

const {
  getSymbolRiskTiers,
  validateRiskTiers,
} = require("../tiers/risk_tier.service");

const calculateCrossLiquidationPrice = async ({
  symbol,
  crossPositions = [],
  crossPoolEquity,
  markPrices = {},
  transaction = null,
}) => {
  const targetSymbol = String(symbol || "").trim().toUpperCase();
  const equity = toNumber(crossPoolEquity);

  if (!targetSymbol || !Array.isArray(crossPositions) || !crossPositions.length ||
      !Number.isFinite(equity) || equity <= 0) {
    return null;
  }

  const targetPositions = crossPositions.filter(
    (p) => String(p.symbol || "").trim().toUpperCase() === targetSymbol
  );

  if (!targetPositions.length) return null;

  const tiers = validateRiskTiers(
    await getSymbolRiskTiers({ symbol: targetSymbol, transaction })
  );

  const signedQuantity = targetPositions.reduce((total, p) => {
    const q = toNumber(p.quantity);
    return total + (String(p.side).toUpperCase() === "LONG" ? q : -q);
  }, 0);

  if (!Number.isFinite(signedQuantity) || signedQuantity === 0) return null;

  const currentPrice = toNumber(markPrices[targetSymbol]);
  if (!Number.isFinite(currentPrice) || currentPrice <= 0) return null;

  const targetEntryValue = targetPositions.reduce((total, p) => {
    const q = toNumber(p.quantity);
    const entry = toNumber(p.entryPrice);
    return total + (String(p.side).toUpperCase() === "LONG" ? -1 : 1) * q * entry;
  }, 0);

  const currentTargetPnl =
    signedQuantity * currentPrice + targetEntryValue;

  const baseEquity = equity - currentTargetPnl;

  const otherMaintenance = crossPositions
    .filter((p) => String(p.symbol || "").trim().toUpperCase() !== targetSymbol)
    .reduce((total, p) => total + toNumber(p.maintenanceMargin), 0);

  const maintenanceAt = (price) => {
    let total = 0;

    for (const p of targetPositions) {
      const notional = toNumber(p.quantity) * price;
      const tier = tiers.find(
        (t) =>
          notional >= t.notionalFloor &&
          (t.notionalCap === null || notional < t.notionalCap)
      );

      if (!tier) return null;

      total += notional * tier.maintenanceMarginRate - tier.maintenanceAmount;
    }

    return total;
  };

  const differenceAt = (price) => {
    const maintenance = maintenanceAt(price);
    if (maintenance === null) return null;

    const equityAtPrice = baseEquity + signedQuantity * price + targetEntryValue;
    return equityAtPrice - otherMaintenance - maintenance;
  };

  const currentDifference = differenceAt(currentPrice);
  if (currentDifference === null || currentDifference <= 0) return null;

  let low;
  let high;

 if (signedQuantity > 0) {
  low = 0.00000001;
  high = currentPrice;

  const lowDifference = differenceAt(low);

  // No liquidation crossing exists in the valid price range.
  if (lowDifference === null || lowDifference > 0) {
    return null;
  }
  } else {
    low = currentPrice;
    high = currentPrice * 2;

    let attempts = 0;
    while (differenceAt(high) > 0 && attempts < 50) {
      high *= 2;
      attempts++;
    }

    if (differenceAt(high) === null || differenceAt(high) > 0) return null;
  }

  for (let i = 0; i < 100; i++) {
    const mid = (low + high) / 2;
    const difference = differenceAt(mid);

    if (difference === null) return null;

    if (signedQuantity > 0) {
      if (difference > 0) high = mid;
      else low = mid;
    } else {
      if (difference > 0) low = mid;
      else high = mid;
    }
  }

  const result = round((low + high) / 2);

  if (
    !Number.isFinite(result) ||
    result <= 0 ||
    (signedQuantity > 0 && result >= currentPrice) ||
    (signedQuantity < 0 && result <= currentPrice)
  ) {
    return null;
  }

  return result;
};

module.exports = {
  calculateCrossLiquidationPrice,
};
