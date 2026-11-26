
const axios = require("axios");
const config = require("../../config/binannce");

let exchangeInfoCache = null;
let exchangeInfoExpiry = 0;
let exchangeInfoPromise = null;

let premiumIndexCache = null;
let premiumIndexExpiry = 0;
let premiumIndexPromise = null;

const EXCHANGE_INFO_TTL = 24 * 60 * 60 * 1000; // 24 hours
const PREMIUM_INDEX_TTL = 5 * 1000; // 5 seconds

const getExchangeInfo = async () => {
  if (exchangeInfoCache && Date.now() < exchangeInfoExpiry) {
    return exchangeInfoCache;
  }

  if (exchangeInfoPromise) return exchangeInfoPromise;

  exchangeInfoPromise = (async () => {
    try {
      const { data } = await axios.get(
        `${config.futuresBaseUrl}/exchangeInfo`,
        { timeout: 10000 }
      );

      exchangeInfoCache = data;
      exchangeInfoExpiry = Date.now() + EXCHANGE_INFO_TTL;

      console.log("✅ Binance Exchange Info cache refreshed");

      return data;
    } finally {
      exchangeInfoPromise = null;
    }
  })();

  return exchangeInfoPromise;
};

const getPremiumIndex = async () => {
  if (premiumIndexCache && Date.now() < premiumIndexExpiry) {
    return premiumIndexCache;
  }

  if (premiumIndexPromise) return premiumIndexPromise;

  premiumIndexPromise = (async () => {
    try {
      const { data } = await axios.get(
        `${config.futuresBaseUrl}/premiumIndex`,
        { timeout: 10000 }
      );

      premiumIndexCache = data;
      premiumIndexExpiry = Date.now() + PREMIUM_INDEX_TTL;

      console.log("✅ Binance Premium Index cache refreshed");

      return data;
    } finally {
      premiumIndexPromise = null;
    }
  })();

  return premiumIndexPromise;
};

module.exports = {
  getExchangeInfo,
  getPremiumIndex,
};
