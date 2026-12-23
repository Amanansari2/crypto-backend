
const marketEvents = require("../../event/market_event.service");
const marketStream = require("../../../../websocket/binance_market_stream.service");

const {
    TradingAccount,
    TradingOrder,
    TradingPosition,
    TradingTransaction,
} = require("../../../../models/trading");

const {
    buildReservedOrders,
} = require("../../calculations/account_calculation.service");

const {
    detectLiquidationCandidates,
    executeLiquidationCandidate,
} = require("./liquidation_execuation.service");

const subscribedSymbols = new Set();
const processingAccounts = new Set();




let isStarted = false;
let syncTimer = null;
let isSyncing = false;

const processAccountLiquidation = async (accountId) => {
    const normalizedAccountId = String(accountId);

    if (processingAccounts.has(normalizedAccountId)) {
        return;
    }

    processingAccounts.add(normalizedAccountId);

    try {
        const account = await TradingAccount.findOne({
            where: {
                accountId: normalizedAccountId,
                status: "ACTIVE",
            },
        });

        if (!account) return;

        const positions = await TradingPosition.findAll({
            where: {
                accountId: normalizedAccountId,
                status: "OPEN",
            },
        });

        if (positions.length === 0) return;

        const markPrices = {};

        for (const position of positions) {
            const symbol = position.symbol;

            if (!marketStream.isPriceFresh(symbol)) {
                return;
            }

            const marketData = marketStream.getMarketData(symbol);
            const markPrice = Number(marketData?.markPrice);

            if (!Number.isFinite(markPrice) || markPrice <= 0) {
                return;
            }

            markPrices[symbol] = markPrice;
        }

        const activeLimitOrders = await TradingOrder.findAll({
            where: {
                accountId: normalizedAccountId,
                orderType: "LIMIT",
                status: ["OPEN", "PARTIALLY_FILLED"],
            },
            attributes: [
                "id",
                "orderType",
                "status",
                "marginMode",
            ],
        });

        let marginTransactions = [];

        if (activeLimitOrders.length > 0) {
            const orderIds = activeLimitOrders.map(
                (order) => order.id
            );

            marginTransactions = await TradingTransaction.findAll({
                where: {
                    accountId: normalizedAccountId,
                    type: "MARGIN",
                    referenceType: "ORDER",
                    referenceId: orderIds,
                },
                attributes: [
                    "type",
                    "referenceType",
                    "referenceId",
                    "amount",
                    "description",
                ],
            });
        }

        const reservedOrders = buildReservedOrders({
            orders: activeLimitOrders,
            marginTransactions,
        });

        const detection = await detectLiquidationCandidates({
            account,
            positions,
            reservedOrders,
            markPrices,
        });

        if (!detection.liquidationRequired) return;

        for (const candidate of detection.candidates) {
            try {
                await executeLiquidationCandidate(candidate);
            } catch (error) {
                console.error(
                    `❌ Liquidation execution failed | ${candidate.tradeId}:`,
                    error.message
                );
            }
        }
    } catch (error) {
        console.error(
            `❌ Liquidation monitor error | Account ${normalizedAccountId}:`,
            error.message
        );
    } finally {
        processingAccounts.delete(normalizedAccountId);
    }
};

const handleMarkPrice = async (data) => {
    //    console.log("🚨 LIQUIDATION MARK PRICE EVENT:", data?.symbol, data?.markPrice);
    if (!data?.symbol || !Number.isFinite(Number(data.markPrice))) {
        return;
    }

    try {
        const affectedPositions = await TradingPosition.findAll({
            where: {
                symbol: data.symbol,
                status: "OPEN",
            },
            attributes: ["accountId"],
        });

        const accountIds = [
            ...new Set(
                affectedPositions.map(
                    (position) => String(position.accountId)
                )
            ),
        ];

        for (const accountId of accountIds) {
            await processAccountLiquidation(accountId);
        }
    } catch (error) {
        console.error(
            "❌ Liquidation mark price handler error:",
            error.message
        );
    }
};

const syncOpenPositionSymbols = async () => {
    if (isSyncing) return;

    isSyncing = true;

    try {
        const openPositions = await TradingPosition.findAll({
            where: {
                status: "OPEN",
            },
            attributes: ["symbol"],
        });

        const activeSymbols = new Set(
            openPositions.map((position) => position.symbol)
        );

        for (const symbol of activeSymbols) {
            if (subscribedSymbols.has(symbol)) continue;

            if (marketStream.requireMarkPrice(symbol)) {
                subscribedSymbols.add(symbol);
            }
        }

        for (const symbol of subscribedSymbols) {
            if (activeSymbols.has(symbol)) continue;

            marketStream.releaseMarkPrice(symbol);
            subscribedSymbols.delete(symbol);
        }
    } catch (error) {
        console.error(
            "❌ Liquidation symbol sync error:",
            error.message
        );
    } finally {
        isSyncing = false;
    }
};

const startLiquidationMonitor = async () => {
    if (isStarted) return;

    await syncOpenPositionSymbols();

    marketEvents.on("markPrice", handleMarkPrice);

    syncTimer = setInterval(
        syncOpenPositionSymbols,
        5000
    );

    isStarted = true;

    console.log(
        `🚨 Liquidation monitor started | Symbols: ${subscribedSymbols.size}`
    );
};

module.exports = {
    startLiquidationMonitor,
};
