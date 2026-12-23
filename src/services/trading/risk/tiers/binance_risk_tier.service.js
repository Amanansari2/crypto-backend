
const axios = require("axios");
const crypto = require("crypto");

const config = require("../../../../config/env");

// --------------------------------------------------
// Generate Binance HMAC SHA256 Signature
// --------------------------------------------------

const generateSignature = (queryString) => {
  if (!config.binanceApiSecret) {
    throw new Error("Binance API Secret is missing");
  }

  return crypto
    .createHmac("sha256", config.binanceApiSecret)
    .update(queryString)
    .digest("hex");
};

// --------------------------------------------------
// Fetch Binance Risk Brackets
// --------------------------------------------------

const getBinanceRiskBrackets = async (symbol = null) => {
  if (!config.binanceApiKey || !config.binanceApiSecret) {
    throw new Error("Binance API credentials are missing");
  }

  const params = {
    timestamp: Date.now(),
    recvWindow: 5000,
  };

  if (symbol) {
    params.symbol = String(symbol).trim().toUpperCase();
  }

  const queryString = new URLSearchParams(params).toString();

  const signature = generateSignature(queryString);

  const url =
    `${config.binanceFBaseUrl}/leverageBracket` +
    `?${queryString}&signature=${signature}`;

  try {
    const { data } = await axios.get(url, {
      headers: {
        "X-MBX-APIKEY": config.binanceApiKey,
      },
      timeout: 10000,
    });

    return data;
  } catch (error) {
    const message =
      error.response?.data?.msg ||
      error.message;

    throw new Error(
      `Binance Risk Bracket API failed: ${message}`
    );
  }
};

module.exports = {
  getBinanceRiskBrackets,
};
