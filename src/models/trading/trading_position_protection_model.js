
const { DataTypes } = require("sequelize");
const sequelize = require("../../config/db");

const TradingPositionProtection = sequelize.define(
  "TradingPositionProtection",
  {
    id: {
      type: DataTypes.BIGINT.UNSIGNED,
      autoIncrement: true,
      primaryKey: true,
    },

    positionId: {
      type: DataTypes.BIGINT.UNSIGNED,
      allowNull: false,
      field: "position_id",
    },

    accountId: {
      type: DataTypes.STRING(50),
      allowNull: false,
      field: "account_id",
    },

    quantity: {
      type: DataTypes.DECIMAL(30, 8),
      allowNull: false,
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
        "ACTIVE",
        "TRIGGERED",
        "CANCELLED",
        "COMPLETED"
      ),
      allowNull: false,
      defaultValue: "ACTIVE",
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
    tableName: "trading_position_protections",
    timestamps: true,
    createdAt: "createdAt",
    updatedAt: "updatedAt",
    indexes: [
      {
        name: "idx_protection_position_status",
        fields: ["positionId", "status"],
      },
      {
        name: "idx_protection_account",
        fields: ["accountId"],
      },
    ],
  }
);

module.exports = TradingPositionProtection;
