
const {
  toNumber,
  round,
} = require("../../calculations/trading_calculation.service");

const {
  calculateAccountSnapshot,
} = require("../../calculations/account_calculation.service");

const {
  calculatePositionRiskSnapshot,
} = require("../position/position_risk.service");

const calculateAccountRiskSnapshot = async ({
  account,
  positions = [],
  reservedOrders = [],
  markPrices,
  transaction = null,
}) => {
  if (!account) {
    throw new Error("Account is required");
  }

  if (!Array.isArray(positions) || !Array.isArray(reservedOrders)) {
    throw new Error("Invalid account positions or reserved orders");
  }

  if (!markPrices || typeof markPrices !== "object") {
    throw new Error("Mark prices are required");
  }

  const openPositions = positions.filter(
    (position) =>
      String(position.status || "").toUpperCase() === "OPEN"
  );

  // Calculate individual risk for every open position.
  const positionRiskSnapshots = await Promise.all(
    openPositions.map(async (position) => {
      const symbol = String(position.symbol || "")
        .trim()
        .toUpperCase();

      const markPrice = markPrices[symbol];

      if (markPrice === undefined || markPrice === null) {
        throw new Error(`Mark price missing for ${symbol}`);
      }

      return calculatePositionRiskSnapshot({
        position,
        markPrice,
        transaction,
      });
    })
  );

  // Use freshly calculated unrealized PnL in account calculation.
  const updatedPositions = openPositions.map((position) => {
    const risk = positionRiskSnapshots.find(
      (item) => String(item.positionId) === String(position.id)
    );

    return {
  ...(typeof position.toJSON === "function"
    ? position.toJSON()
    : position),
  unrealizedPnl: risk ? risk.unrealizedPnl : position.unrealizedPnl,
};
  });


  // Existing account calculation service remains unchanged.
  const accountSnapshot = calculateAccountSnapshot({
    account,
    positions: updatedPositions,
    reservedOrders,
  });

  

  // Only CROSS positions contribute to Cross Maintenance Margin.
  const crossPositions = positionRiskSnapshots.filter(
    (position) => position.marginMode === "CROSS"
  );

  const isolatedPositions = positionRiskSnapshots.filter(
    (position) => position.marginMode === "ISOLATED"
  );

  const crossMaintenanceMargin = round(
    crossPositions.reduce(
      (total, position) =>
        total + toNumber(position.maintenanceMargin),
      0
    )
  );

  const crossPoolEquity = toNumber(accountSnapshot.crossPoolEquity);

  const crossAvailableBalance = toNumber(
    accountSnapshot.availableBalance
  );

  const crossMarginLevel =
    crossMaintenanceMargin > 0
      ? round(crossPoolEquity / crossMaintenanceMargin)
      : null;

  const crossMarginRatio =
    crossPoolEquity > 0
      ? round((crossMaintenanceMargin / crossPoolEquity) * 100)
      : crossMaintenanceMargin > 0
        ? null
        : 0;

  // Account-level Cross liquidation condition.
  const crossLiquidationRequired =
    crossPositions.length > 0 &&
    crossPoolEquity <= crossMaintenanceMargin;

  return {
    ...accountSnapshot,

    crossRisk: {
      positionCount: crossPositions.length,
      crossPoolEquity: round(crossPoolEquity),
      crossUsedMargin: round(accountSnapshot.crossUsedMargin),
      crossAvailableBalance: round(crossAvailableBalance),
      maintenanceMargin: crossMaintenanceMargin,
      marginLevel: crossMarginLevel,
      marginRatio: crossMarginRatio,
      liquidationRequired: crossLiquidationRequired,
    },

    isolatedRisk: {
      positionCount: isolatedPositions.length,
      positions: isolatedPositions,
    },

    positions: positionRiskSnapshots,

    timestamp: Date.now(),
  };
};

module.exports = {
  calculateAccountRiskSnapshot,
};
