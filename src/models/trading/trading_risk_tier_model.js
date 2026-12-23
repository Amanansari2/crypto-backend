
const { DataTypes } = require("sequelize");
const sequelize = require("../../config/db");

const TradingRiskTier = sequelize.define(
  "TradingRiskTier",
  {
    id: {
      type: DataTypes.BIGINT.UNSIGNED,
      autoIncrement: true,
      primaryKey: true,
    },

    symbol: {
      type: DataTypes.STRING(30),
      allowNull: false,
    },

    tier: {
      type: DataTypes.INTEGER,
      allowNull: false,
    },

    notionalFloor: {
      type: DataTypes.DECIMAL(30, 8),
      allowNull: false,
      defaultValue: 0,
      field: "notional_floor",
    },

   notionalCap: {
  type: DataTypes.DECIMAL(30, 8),
  allowNull: true,
  field: "notional_cap",
},

    maintenanceMarginRate: {
      type: DataTypes.DECIMAL(18, 10),
      allowNull: false,
      field: "maintenance_margin_rate",
    },

    maintenanceAmount: {
      type: DataTypes.DECIMAL(30, 8),
      allowNull: false,
      defaultValue: 0,
      field: "maintenance_amount",
    },

    isActive: {
      type: DataTypes.BOOLEAN,
      allowNull: false,
      defaultValue: true,
      field: "is_active",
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
    tableName: "trading_risk_tiers",
    timestamps: true,
    createdAt: "createdAt",
    updatedAt: "updatedAt",
  }
);

module.exports = TradingRiskTier;
