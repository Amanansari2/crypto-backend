const express = require("express");
const authMiddleware = require("../../middlewares/auth.middleware");
const {
  getMarketOrderIdempotencyStatus,
  placeMarketOrder,
  placeLimitOrderController,
  updateTpSl,
  getTradingAccount,
  getOpenPositions,
  closePosition,
  getOpenLimitOrders,
  cancelLimitOrderController,
  modifyLimitOrderController,
  getOrderHistory,  
  getTradingHistory,
  getPositionHistory,
   getPositionMode,
  checkPositionModeEligibility,
  updatePositionMode,
  createPositionProtection,
modifyPositionProtection,
cancelPositionProtection,
switchMarginMode,
} = require("../../controllers/trading/trading_controller");

const router = express.Router();
router.use(authMiddleware);

router.post(
  "/orders/market",
  placeMarketOrder
);

router.post(
  "/orders/limit",
  placeLimitOrderController
);

router.put(
    "/positions/:tradeId/tp-sl",
    updateTpSl
  );

router.get(
  "/accounts/:accountId",
  getTradingAccount
);

router.get(
  "/positions/:accountId",
  getOpenPositions
);

router.post(
  "/positions/:tradeId/close",
  closePosition
);

router.get(
  "/orders/open/:accountId",
  getOpenLimitOrders
);

router.delete(
  "/orders/:tradeId",
  cancelLimitOrderController
);

router.put(
  "/orders/:tradeId/modify",
  modifyLimitOrderController
);

//---------------------------histrory

router.get(
  "/orders/history/:accountId",
  getOrderHistory
);

router.get(
  "/orders/trading-history/:accountId",
   getTradingHistory
  );

  router.get(
  "/orders/positions/history/:accountId",
  getPositionHistory
);

router.get(
  "/accounts/:accountId/position-mode-eligibility",
  checkPositionModeEligibility
);

router.put(
  "/accounts/:accountId/position-mode",
  updatePositionMode 
);

router.get(
  "/orders/idempotency/:idempotencyKey",
  getMarketOrderIdempotencyStatus
);

router.get(
  "/accounts/:accountId/position-mode",
  getPositionMode
);


// Additional TP/SL protections

router.post(
  "/positions/:positionId/protections",
  createPositionProtection
);

router.put(
  "/positions/:positionId/protections/:protectionId",
  modifyPositionProtection
);

router.delete(
  "/positions/:positionId/protections/:protectionId",
  cancelPositionProtection
);


router.put(
  "/accounts/:accountId/margin-mode",
  switchMarginMode
);

module.exports = router;   