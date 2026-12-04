
const { DataTypes } = require("sequelize");

const sequelize = require("../../config/db");

const TradingOrder = sequelize.define(
  "TradingOrder",
  {
    id: {
      type: DataTypes.BIGINT.UNSIGNED,
      autoIncrement: true,
      primaryKey: true,
    },

    // Every order has its own independent UUID.
    tradeId: {
      type: DataTypes.UUID,
      allowNull: false,
      defaultValue: DataTypes.UUIDV4,
      field: "trade_id",
    },

        // Prevent duplicate order submissions for the same account.
    idempotencyKey: {
      type: DataTypes.STRING(36),
      allowNull: true,
      field: "idempotency_key",
    },

    idempotencyResponse: {
  type: DataTypes.TEXT("long"),
  allowNull: true,
  field: "idempotency_response",
},

    accountId: {
      type: DataTypes.STRING(50),
      allowNull: false,
      field: "account_id",
    },

    symbol: {
      type: DataTypes.STRING(30),
      allowNull: false,
    },

    side: {
      type: DataTypes.ENUM("BUY", "SELL"),
      allowNull: false,
    },

    positionSide: {
      type: DataTypes.ENUM("LONG", "SHORT"),
      allowNull: true,
      field: "position_side",
    },

    orderType: {
      type: DataTypes.ENUM(
        "MARKET",
        "LIMIT",
        "BBO",
        "TRIGGER",
        "SCALED",
        "STOP",
        "STOP_MARKET",
        "TAKE_PROFIT",
        "TAKE_PROFIT_MARKET"
      ),
      allowNull: false,
      field: "order_type",
    },

    quantity: {
      type: DataTypes.DECIMAL(30, 8),
      allowNull: false,
    },

    price: {
      type: DataTypes.DECIMAL(30, 8),
      allowNull: true,
    },

    triggerPrice: {
      type: DataTypes.DECIMAL(30, 8),
      allowNull: true,
      field: "trigger_price",
    },

    leverage: {
      type: DataTypes.INTEGER,
      allowNull: false,
      defaultValue: 1,
    },

    marginMode: {
      type: DataTypes.ENUM("ISOLATED", "CROSS"),
      allowNull: false,
      defaultValue: "ISOLATED",
      field: "margin_mode",
    },

    reduceOnly: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: false,
      field: "reduce_only",
    },

    takeProfit: {
      type: DataTypes.DECIMAL(30, 8),
      allowNull: true,
      field: "take_profit",
    },

    stopLoss: {
      type: DataTypes.DECIMAL(30, 8),
      allowNull: true,
      field: "stop_loss",
    },

    status: {
      type: DataTypes.ENUM(
        "NEW",
        "OPEN",
        "PARTIALLY_FILLED",
        "FILLED",
        "CANCELLED",
        "TRIGGERED",
        "REJECTED",
        "EXPIRED"
      ),
      allowNull: false,
      defaultValue: "OPEN",
    },

    filledQuantity: {
      type: DataTypes.DECIMAL(30, 8),
      allowNull: false,
      defaultValue: 0,
      field: "filled_quantity",
    },

    averagePrice: {
      type: DataTypes.DECIMAL(30, 8),
      allowNull: true,
      field: "average_price",
    },

    fee: {
      type: DataTypes.DECIMAL(30, 8),
      allowNull: false,
      defaultValue: 0,
    },

    parentOrderId: {
      type: DataTypes.BIGINT.UNSIGNED,
      allowNull: true,
      field: "parent_order_id",
    },

    createdAt: {
      type: DataTypes.DATE,
      allowNull: false,
      field: "created_at",
      defaultValue: DataTypes.NOW,
    },

    updatedAt: {
      type: DataTypes.DATE,
      allowNull: false,
      field: "updated_at",
      defaultValue: DataTypes.NOW,
    },
  },
  {
    tableName: "trading_orders",

    timestamps: true,
    createdAt: "createdAt",
    updatedAt: "updatedAt",

    indexes: [
      {
        name: "uq_orders_trade_id",
        unique: true,
        fields: ["trade_id"],
      },
            {
        name: "uq_orders_account_idempotency",
        unique: true,
        fields: ["account_id", "idempotency_key"],
      },
      {
        name: "idx_orders_account",
        fields: ["account_id"],
      },
      {
        name: "idx_orders_symbol",
        fields: ["symbol"],
      },
      {
        name: "idx_orders_status",
        fields: ["status"],
      },
      {
        name: "idx_orders_parent",
        fields: ["parent_order_id"],
      },
      {
        name: "idx_orders_account_status_created",
        fields: ["account_id", "status", "created_at"],
      },
      {
        name: "idx_orders_account_symbol_status",
        fields: ["account_id", "symbol", "status"],
      },
    ],
  }
);

module.exports = TradingOrder;
