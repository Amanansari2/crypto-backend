
const axios = require("axios");
const crypto = require("crypto");

const env = require("../../config/env");
const config = require("../../config/binannce");

const SymbolLeverageLimit = require(
  "../../models/binance/symbol_leverage_limit_model"
);

const fetchAndSaveLeverageLimits = async () => {
  try {
    if (!env.binanceApiKey || !env.binanceApiSecret) {
      throw new Error("Binance API credentials missing in .env");
    }

    const timestamp = Date.now();
    const recvWindow = 5000;

    const queryString = new URLSearchParams({
      timestamp: String(timestamp),
      recvWindow: String(recvWindow),
    }).toString();

    const signature = crypto
      .createHmac("sha256", env.binanceApiSecret.trim())
      .update(queryString)
      .digest("hex");

    const url =
      `${config.futuresBaseUrl}/leverageBracket` +
      `?${queryString}&signature=${signature}`;

    const { data } = await axios.get(url, {
      headers: {
        "X-MBX-APIKEY": env.binanceApiKey.trim(),
      },
      timeout: 15000,
    });

    if (!Array.isArray(data)) {
      throw new Error("Invalid Binance leverage response");
    }

    const rows = data
      .filter(
        (item) =>
          item.symbol &&
          Array.isArray(item.brackets) &&
          item.brackets.length > 0
      )
      .map((item) => ({
        symbol: item.symbol,
        maxLeverage: Number(item.brackets[0].initialLeverage),
      }))
      .filter(
        (item) =>
          Number.isInteger(item.maxLeverage) &&
          item.maxLeverage > 0
      );

    if (rows.length === 0) {
      throw new Error("No valid leverage data received from Binance");
    }

    await SymbolLeverageLimit.bulkCreate(rows, {
      updateOnDuplicate: ["max_leverage", "updated_at"],
    });

    console.log(
      `✅ Binance leverage limits saved: ${rows.length} symbols`
    );

    return rows.length;
  } catch (error) {
    console.error(
      "❌ Leverage limit sync failed:",
      error.response?.data || error.message
    );

    throw error;
  }
};

module.exports = {
  fetchAndSaveLeverageLimits,
};
