
const TradingRiskTier = require("../../../../models/trading/trading_risk_tier_model");

const toNumber = (value, field) => {
  const number = Number(value);

  if (!Number.isFinite(number)) {
    throw new Error(`Invalid ${field}`);
  }

  return number;
};

// Fetch active risk tiers for a symbol
const getSymbolRiskTiers = async ({
  symbol,
  transaction = null,
}) => {
  if (!symbol || typeof symbol !== "string") {
    throw new Error("Valid symbol is required");
  }

  const tiers = await TradingRiskTier.findAll({
    where: {
      symbol: symbol.toUpperCase(),
      isActive: true,
    },
    order: [["tier", "ASC"]],
    ...(transaction ? { transaction } : {}),
  });

  if (!tiers.length) {
    throw new Error(`No active risk tiers configured for ${symbol}`);
  }

  return tiers;
};

// Validate tier configuration

const validateRiskTiers = (tiers) => {
  if (!Array.isArray(tiers) || !tiers.length) {
    throw new Error("Risk tiers are required");
  }

  const normalized = tiers.map((tier) => {
    const tierNumber = toNumber(tier.tier, "tier");
    const floor = toNumber(tier.notionalFloor, "notional floor");

    const cap =
      tier.notionalCap === null ||
      tier.notionalCap === undefined
        ? null
        : toNumber(tier.notionalCap, "notional cap");

    const rate = toNumber(
      tier.maintenanceMarginRate,
      "maintenance margin rate"
    );

    const amount = toNumber(
      tier.maintenanceAmount,
      "maintenance amount"
    );

    if (!Number.isInteger(tierNumber) || tierNumber <= 0) {
      throw new Error("Invalid risk tier number");
    }

    if (floor < 0 || (cap !== null && cap <= floor)) {
      throw new Error(`Invalid notional range in tier ${tierNumber}`);
    }

    if (rate <= 0 || rate > 1) {
      throw new Error(`Invalid maintenance rate in tier ${tierNumber}`);
    }

    if (amount < 0) {
      throw new Error(`Invalid maintenance amount in tier ${tierNumber}`);
    }

    return {
      tier: tierNumber,
      notionalFloor: floor,
      notionalCap: cap,
      maintenanceMarginRate: rate,
      maintenanceAmount: amount,
    };
  });

  if (normalized[0].tier !== 1 || normalized[0].notionalFloor !== 0) {
    throw new Error("First tier must start from notional zero");
  }

  for (let i = 0; i < normalized.length; i++) {
    const current = normalized[i];
    const next = normalized[i + 1];

    if (next) {
      if (current.notionalCap === null) {
        throw new Error("Only the final tier can have unlimited notional");
      }

      if (next.tier !== current.tier + 1) {
        throw new Error("Risk tier numbers must be consecutive");
      }

      if (next.maintenanceMarginRate < current.maintenanceMarginRate) {
        throw new Error(
          "Maintenance margin rate cannot decrease in higher tiers"
        );
      }

      if (next.notionalFloor !== current.notionalCap) {
        throw new Error("Risk tier ranges must be continuous without gaps");
      }

      const boundary = current.notionalCap;

      const expectedAmount =
        boundary * (next.maintenanceMarginRate - current.maintenanceMarginRate) +
        current.maintenanceAmount;

      if (Math.abs(next.maintenanceAmount - expectedAmount) > 0.00000001) {
        throw new Error(
          `Incorrect cumulative maintenance amount in tier ${next.tier}`
        );
      }
    }
  }

  return normalized;
};

const selectRiskTier = (tiers, notional) => {
  const value = toNumber(notional, "notional");

  if (value <= 0) {
    throw new Error("Notional must be greater than zero");
  }

  const validatedTiers = validateRiskTiers(tiers);

  const matchingTier = validatedTiers.find(
    (tier) =>
      value >= tier.notionalFloor &&
      (tier.notionalCap === null || value < tier.notionalCap)
  );

  if (!matchingTier) {
    throw new Error(`No risk tier configured for notional ${value}`);
  }

  return matchingTier;
};


// Calculate maintenance margin
const calculateMaintenanceMargin = ({
  notional,
  maintenanceMarginRate,
  maintenanceAmount,
}) => {
  const positionNotional = toNumber(notional, "notional");
  const rate = toNumber(
    maintenanceMarginRate,
    "maintenance margin rate"
  );
  const amount = toNumber(
    maintenanceAmount,
    "maintenance amount"
  );

  if (positionNotional <= 0) {
    throw new Error("Notional must be greater than zero");
  }

  if (rate < 0 || rate > 1 || amount < 0) {
    throw new Error("Invalid maintenance margin configuration");
  }

  const maintenanceMargin =
    positionNotional * rate - amount;

  if (maintenanceMargin < 0) {
    throw new Error("Calculated maintenance margin cannot be negative");
  }

  return Number(maintenanceMargin.toFixed(8));
};

// Complete risk calculation for a symbol and notional
const calculatePositionRisk = async ({
  symbol,
  notional,
  transaction = null,
}) => {
  const tiers = await getSymbolRiskTiers({
    symbol,
    transaction,
  });

  const selectedTier = selectRiskTier(tiers, notional);

  const maintenanceMargin = calculateMaintenanceMargin({
    notional,
    maintenanceMarginRate: selectedTier.maintenanceMarginRate,
    maintenanceAmount: selectedTier.maintenanceAmount,
  });

  return {
    symbol: symbol.toUpperCase(),
    notional: Number(Number(notional).toFixed(8)),
    tier: selectedTier.tier,
    notionalFloor: selectedTier.notionalFloor,
    notionalCap: selectedTier.notionalCap,
    maintenanceMarginRate: selectedTier.maintenanceMarginRate,
    maintenanceAmount: selectedTier.maintenanceAmount,
    maintenanceMargin,
  };
};

module.exports = {
  getSymbolRiskTiers,
  validateRiskTiers,
  selectRiskTier,
  calculateMaintenanceMargin,
  calculatePositionRisk,
};
