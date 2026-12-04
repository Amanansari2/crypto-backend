
// const round = (value, decimals = 8) => {
//   return Number(Number(value).toFixed(decimals));
// };

// const toNumber = (value) => Number(value);

// // Notional = Quantity × Price
// const calculateNotional = (quantity, price) => {
//   return round(quantity * price);
// };

// // Margin = Notional ÷ Leverage
// const calculateMargin = (notional, leverage) => {
//   return round(notional / leverage);
// };

// // Fee calculation only — no wallet deduction here
// const calculateFee = (notional, feeRate) => {
//   return round(notional * feeRate);
// };

// // Unrealized PnL
// const calculateUnrealizedPnl = ({
//   side,
//   entryPrice,
//   markPrice,
//   quantity,
// }) => {
//   const pnl = side === "LONG"
//     ? (markPrice - entryPrice) * quantity
//     : (entryPrice - markPrice) * quantity;

//   return round(pnl);
// };

// // Realized PnL
// const calculateRealizedPnl = ({
//   side,
//   entryPrice,
//   exitPrice,
//   quantity,
// }) => {
//   const pnl = side === "LONG"
//     ? (exitPrice - entryPrice) * quantity
//     : (entryPrice - exitPrice) * quantity;

//   return round(pnl);
// };

// // ROI = PnL ÷ Margin × 100
// const calculateRoi = (pnl, margin) => {
//   if (!margin) return 0;

//   return round((pnl / margin) * 100);
// };

// // Partial or full margin release
// const calculateReleasedMargin = ({
//   oldMargin,
//   closeQuantity,
//   oldQuantity,
// }) => {
//   if (!oldQuantity) return 0;

//   return round(oldMargin * (closeQuantity / oldQuantity));
// };

// module.exports = {
//   round,
//   toNumber,
//   calculateNotional,
//   calculateMargin,
//   calculateFee,
//   calculateUnrealizedPnl,
//   calculateRealizedPnl,
//   calculateRoi,
//   calculateReleasedMargin,
// };





const assertFinite = (value, name) => {
  if (!Number.isFinite(Number(value))) {
    throw new Error(`Invalid ${name}`);
  }
};

const assertPositive = (value, name) => {
  assertFinite(value, name);

  if (Number(value) <= 0) {
    throw new Error(`${name} must be greater than zero`);
  }
};

const round = (value, decimals = 8) => {
  assertFinite(value, "rounding value");

  if (
    !Number.isInteger(decimals) ||
    decimals < 0 ||
    decimals > 100
  ) {
    throw new Error("Invalid decimal precision");
  }

  return Number(Number(value).toFixed(decimals));
};

const toNumber = (value) => Number(value);

// Notional = Quantity × Price
const calculateNotional = (quantity, price) => {
  assertPositive(quantity, "quantity");
  assertPositive(price, "price");

  return round(Number(quantity) * Number(price));
};

// Margin = Notional ÷ Leverage
const calculateMargin = (notional, leverage) => {
  assertFinite(notional, "notional");
  assertPositive(leverage, "leverage");

  if (Number(notional) < 0) {
    throw new Error("Notional cannot be negative");
  }

  return round(Number(notional) / Number(leverage));
};

// Fee calculation only — no wallet deduction here
const calculateFee = (notional, feeRate) => {
  assertFinite(notional, "notional");
  assertFinite(feeRate, "fee rate");

  if (Number(notional) < 0 || Number(feeRate) < 0) {
    throw new Error("Notional and fee rate cannot be negative");
  }

  return round(Number(notional) * Number(feeRate));
};

// Validate PnL inputs
const validatePnlInputs = ({
  side,
  entryPrice,
  exitPrice,
  markPrice,
  quantity,
}) => {
  if (!["LONG", "SHORT"].includes(side)) {
    throw new Error("Invalid position side");
  }

  assertPositive(entryPrice, "entry price");
  assertPositive(quantity, "quantity");

  if (exitPrice !== undefined) {
    assertPositive(exitPrice, "exit price");
  }

  if (markPrice !== undefined) {
    assertPositive(markPrice, "mark price");
  }
};

// Unrealized PnL
const calculateUnrealizedPnl = ({
  side,
  entryPrice,
  markPrice,
  quantity,
}) => {
  validatePnlInputs({
    side,
    entryPrice,
    markPrice,
    quantity,
  });

  const pnl =
    side === "LONG"
      ? (Number(markPrice) - Number(entryPrice)) * Number(quantity)
      : (Number(entryPrice) - Number(markPrice)) * Number(quantity);

  return round(pnl);
};

// Realized PnL
const calculateRealizedPnl = ({
  side,
  entryPrice,
  exitPrice,
  quantity,
}) => {
  validatePnlInputs({
    side,
    entryPrice,
    exitPrice,
    quantity,
  });

  const pnl =
    side === "LONG"
      ? (Number(exitPrice) - Number(entryPrice)) * Number(quantity)
      : (Number(entryPrice) - Number(exitPrice)) * Number(quantity);

  return round(pnl);
};

// ROI = PnL ÷ Margin × 100
const calculateRoi = (pnl, margin) => {
  assertFinite(pnl, "PnL");
  assertFinite(margin, "margin");

  if (Number(margin) < 0) {
    throw new Error("Margin cannot be negative");
  }

  if (Number(margin) === 0) return 0;

  return round((Number(pnl) / Number(margin)) * 100);
};

// Partial or full margin release
const calculateReleasedMargin = ({
  oldMargin,
  closeQuantity,
  oldQuantity,
}) => {
  assertFinite(oldMargin, "old margin");
  assertPositive(oldQuantity, "old quantity");
  assertFinite(closeQuantity, "close quantity");

  if (Number(oldMargin) < 0) {
    throw new Error("Old margin cannot be negative");
  }

  if (
    Number(closeQuantity) < 0 ||
    Number(closeQuantity) > Number(oldQuantity)
  ) {
    throw new Error("Invalid close quantity");
  }

  if (Number(closeQuantity) === 0) return 0;

  return round(
    Number(oldMargin) *
    (Number(closeQuantity) / Number(oldQuantity))
  );
};

module.exports = {
  round,
  toNumber,
  calculateNotional,
  calculateMargin,
  calculateFee,
  calculateUnrealizedPnl,
  calculateRealizedPnl,
  calculateRoi,
  calculateReleasedMargin,
};
