// const BinancePair = require("../../models/binance/binance_pair_model.js");
// const {
//   fetchUSDTTradingPairs,
// } = require("./binance.service");

// const syncBinancePairs = async () => {
//   try {
//     const pairs = await fetchUSDTTradingPairs();

//     // 🧹 clear old data
//     await BinancePair.destroy({ where: {} });

//     // 💾 insert new
//     await BinancePair.bulkCreate(pairs);

//     console.log(`✅ Synced ${pairs.length} pairs`);
//   } catch (error) {
//     console.error("❌ Binance sync failed:", error.message);
//   }
// };

// module.exports = syncBinancePairs; 



const BinancePair = require("../../models/binance/binance_pair_model.js");

const {
  fetchUSDTTradingPairs,
} = require("./binance.service");

const syncBinancePairs = async ({ useFallback = false } = {}) => {
  try {
    const pairs = await fetchUSDTTradingPairs();

    if (!pairs || pairs.length === 0) {
      throw new Error("No Binance trading pairs received");
    }

    await BinancePair.bulkCreate(pairs, {
      updateOnDuplicate: ["baseAsset"],
    });

    console.log(`✅ Synced ${pairs.length} Binance pairs`);

    return true;
  } catch (error) {
    console.error(
      "❌ Binance sync failed:",
      error.response?.data || error.message
    );

    if (useFallback) {
      const existingPairs = await BinancePair.count();

      if (existingPairs > 0) {
        console.log(
          `♻️ Using ${existingPairs} existing Binance pairs from database`
        );
        return false;
      }
    }

    return false;
  }
};

module.exports = syncBinancePairs;
