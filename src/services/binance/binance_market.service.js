// const axios = require("axios");
// const config = require("../../config/binannce");

// const get24hrTicker = async () => {
//   try {
//     const { data } = await axios.get(
//       // `${config.baseUrl}/ticker/24hr`
//       `${config.futuresBaseUrl}/ticker/24hr`,
//     );

//     return data;
//   } catch (error) {
//     console.error(
//       "Binance ticker error:",
//       error.response?.data || error.message
//     );
//     throw error; 
//   }
// };

// module.exports = {
//   get24hrTicker,
// };


const axios = require("axios");
const config = require("../../config/binannce");

const get24hrTicker = async () => {
  const requestUrl = `${config.futuresBaseUrl}/ticker/24hr`;

  try {
    const { data } = await axios.get(requestUrl, {
      timeout: 10000,
    });

    return data;

  } catch (error) {
    console.error("========== BINANCE TICKER ERROR ==========");
    console.error("Request URL:", error.config?.url || requestUrl);
    console.error("Method:", error.config?.method?.toUpperCase() || "GET");
    console.error("Base URL:", error.config?.baseURL || config.futuresBaseUrl);
    console.error("Status:", error.response?.status);
    console.error("Error Response:", error.response?.data || error.message);
    console.error("Time:", new Date().toISOString());
    console.error("===========================================");

    throw error;
  }
};

module.exports = {
  get24hrTicker,
};
