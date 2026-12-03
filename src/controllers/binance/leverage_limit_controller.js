
const SymbolLeverageLimit = require(
  "../../models/binance/symbol_leverage_limit_model"
);

const getLeverageLimit = async (req, res, next) => {
  try {
    const symbol = req.params.symbol.trim().toUpperCase();

    const leverageLimit = await SymbolLeverageLimit.findOne({
      where: { symbol },
      attributes: ["symbol", "maxLeverage"],
    });

    if (!leverageLimit) {
      return res.status(404).json({
        success: false,
        message: `Leverage limit not found for ${symbol}`,
      });
    }

    return res.status(200).json({
      success: true,
      data: {
        symbol: leverageLimit.symbol,
        maxLeverage: leverageLimit.maxLeverage,
      },
    });
  } catch (error) {
    next(error);
  }
};

module.exports = { getLeverageLimit };
