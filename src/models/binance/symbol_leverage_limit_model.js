const { DataTypes } = require("sequelize");
const sequelize = require("../../config/db");

const SymbolLeverageLimit = sequelize.define(
  "SymbolLeverageLimit",
  {
    id: {
      type: DataTypes.BIGINT.UNSIGNED,
      autoIncrement: true,
      primaryKey: true,
    },

    symbol: {
      type: DataTypes.STRING(30),
      allowNull: false,
      unique: true,
    },

    maxLeverage: {
      type: DataTypes.INTEGER,
      allowNull: false,
      field: "max_leverage",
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
    tableName: "symbol_leverage_limits",
    timestamps: true,
    createdAt: "created_at",
    updatedAt: "updated_at",
  }
);

module.exports = SymbolLeverageLimit;