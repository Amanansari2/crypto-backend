
const { DataTypes } = require("sequelize");
const sequelize = require("../../config/db");

const TradingIdempotency = sequelize.define(
  "TradingIdempotency",
  {
    id: {
      type: DataTypes.BIGINT.UNSIGNED,
      primaryKey: true,
      autoIncrement: true,
      allowNull: false,
    },

    accountId: {
      type: DataTypes.STRING(50),
      allowNull: false,
      field: "account_id",
    },

    idempotencyKey: {
      type: DataTypes.STRING(36),
      allowNull: false,
      field: "idempotency_key",
    },

    requestHash: {
      type: DataTypes.CHAR(64),
      allowNull: false,
      field: "request_hash",
    },

    status: {
      type: DataTypes.STRING(20),
      allowNull: false,
      defaultValue: "PENDING",
    },

    response: {
      type: DataTypes.TEXT("long"),
      allowNull: true,
    },

    errorMessage: {
      type: DataTypes.TEXT,
      allowNull: true,
      field: "error_message",
    },
  },
  {
    tableName: "trading_idempotency",
    timestamps: true,
    createdAt: "created_at",
    updatedAt: "updated_at",
  }
);

module.exports = TradingIdempotency;
