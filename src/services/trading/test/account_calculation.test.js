const {
  calculateAccountSnapshot,
  buildReservedOrders,
} = require("../calculations/account_calculation.service");

const assert = require("assert");

const snapshot = calculateAccountSnapshot({
  account: {
    balance: 1080,
    realizedPnl: 0,
    totalFees: 0,
  },

  positions: [
    {
      status: "OPEN",
      marginMode: "CROSS",
      margin: 100,
      unrealizedPnl: -50,
    },
    {
      status: "OPEN",
      marginMode: "ISOLATED",
      margin: 200,
      unrealizedPnl: -30,
    },
  ],

  reservedOrders: [
    {
      status: "OPEN",
      marginMode: "CROSS",
      reservedMargin: 50,
    },
    {
      status: "OPEN",
      marginMode: "ISOLATED",
      reservedMargin: 100,
    },
  ],
});

assert.strictEqual(snapshot.balance, 1080);
assert.strictEqual(snapshot.equity, 1000);
assert.strictEqual(snapshot.crossPoolEquity, 730);
assert.strictEqual(snapshot.crossUsedMargin, 150);
assert.strictEqual(snapshot.availableBalance, 580);
assert.strictEqual(snapshot.totalUsedMargin, 450);

console.log("Account snapshot tests passed!");

// Normal LIMIT order reservation
const reserved = buildReservedOrders({
  orders: [
    {
      id: 101,
      orderType: "LIMIT",
      status: "OPEN",
      marginMode: "CROSS",
    },
  ],

  marginTransactions: [
    {
      type: "MARGIN",
      referenceType: "ORDER",
      referenceId: 101,
      amount: -100,
      description: "Margin reserved for LIMIT BUY 1 BTCUSDT",
    },
    {
      type: "MARGIN",
      referenceType: "ORDER",
      referenceId: 101,
      amount: -20,
      description: "Margin reserved for BUY 0.2 BTCUSDT",
    },
  ],
});

assert.strictEqual(reserved.length, 1);
assert.strictEqual(reserved[0].reservedMargin, 100);
assert.strictEqual(reserved[0].marginMode, "CROSS");

// Partially filled LIMIT reservation
const partial = buildReservedOrders({
  orders: [
    {
      id: 102,
      orderType: "LIMIT",
      status: "PARTIALLY_FILLED",
      marginMode: "ISOLATED",
    },
  ],

  marginTransactions: [
    {
      type: "MARGIN",
      referenceType: "ORDER",
      referenceId: 102,
      amount: -60,
      description: "LIMIT BUY BTCUSDT | Filled: 0.4/1",
    },
    {
      type: "MARGIN",
      referenceType: "ORDER",
      referenceId: 102,
      amount: -10,
      description: "Margin reserved for BUY 0.1 BTCUSDT",
    },
  ],
});

assert.strictEqual(partial.length, 1);
assert.strictEqual(partial[0].reservedMargin, 60);

console.log("Reservation tests passed!");