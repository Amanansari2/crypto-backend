
const { DataTypes } = require("sequelize");

const sequelize = require("../../config/db");

const TradingPosition = sequelize.define(
  "TradingPosition",
  {
    id: {
      type: DataTypes.BIGINT.UNSIGNED,
      autoIncrement: true,
      primaryKey: true,
    },

    // Independent UUID for each position.
    tradeId: {
      type: DataTypes.UUID,
      defaultValue: DataTypes.UUIDV4,
      allowNull: false,
      field: "trade_id",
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
      type: DataTypes.ENUM("LONG", "SHORT"),
      allowNull: false,
    },

    quantity: {
      type: DataTypes.DECIMAL(30, 8),
      allowNull: false,
      defaultValue: 0,
    },

    entryPrice: {
      type: DataTypes.DECIMAL(30, 8),
      allowNull: false,
      field: "entry_price",
    },

    markPrice: {
      type: DataTypes.DECIMAL(30, 8),
      allowNull: false,
      field: "mark_price",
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

    margin: {
      type: DataTypes.DECIMAL(30, 8),
      allowNull: false,
      defaultValue: 0,
    },

    unrealizedPnl: {
      type: DataTypes.DECIMAL(30, 8),
      allowNull: false,
      defaultValue: 0,
      field: "unrealized_pnl",
    },

    realizedPnl: {
      type: DataTypes.DECIMAL(30, 8),
      allowNull: false,
      defaultValue: 0,
      field: "realized_pnl",
    },

    liquidationPrice: {
      type: DataTypes.DECIMAL(30, 8),
      allowNull: true,
      field: "liquidation_price",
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

    takeProfitOrderType: {
  type: DataTypes.ENUM("MARKET", "LIMIT"),
  allowNull: false,
  defaultValue: "MARKET",
  field: "take_profit_order_type",
},

takeProfitLimitPrice: {
  type: DataTypes.DECIMAL(30, 8),
  allowNull: true,
  field: "take_profit_limit_price",
},

stopLossOrderType: {
  type: DataTypes.ENUM("MARKET", "LIMIT"),
  allowNull: false,
  defaultValue: "MARKET",
  field: "stop_loss_order_type",
},

stopLossLimitPrice: {
  type: DataTypes.DECIMAL(30, 8),
  allowNull: true,
  field: "stop_loss_limit_price",
},

takeProfitTriggerSource: {
  type: DataTypes.ENUM("LAST", "MARK", "INDEX"),
  allowNull: false,
  defaultValue: "MARK",
  field: "take_profit_trigger_source",
},

stopLossTriggerSource: {
  type: DataTypes.ENUM("LAST", "MARK", "INDEX"),
  allowNull: false,
  defaultValue: "MARK",
  field: "stop_loss_trigger_source",
},

    status: {
      type: DataTypes.ENUM(
        "OPEN",
        "CLOSED",
        "LIQUIDATED"
      ),
      allowNull: false,
      defaultValue: "OPEN",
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
    tableName: "trading_positions",

    timestamps: true,
    createdAt: "createdAt",
    updatedAt: "updatedAt",

    indexes: [
      {
        name: "uq_trading_positions_trade_id",
        unique: true,
        fields: ["tradeId"],
      },
      {
        name: "idx_positions_account",
        fields: ["accountId"],
      },
      {
        name: "idx_positions_symbol",
        fields: ["symbol"],
      },
      {
        name: "idx_positions_status",
        fields: ["status"],
      },
      {
        name: "idx_positions_account_symbol_status_side",
        fields: ["accountId", "symbol", "status", "side"],
      },
    ],
  }
);

module.exports = TradingPosition;
