
// const axios = require("axios");

// const config = require("../../config/binannce");

// const getOrderBook = async (symbol) => {
//   try {
//     const { data } = await axios.get(
//       `${config.futuresBaseUrl}/depth`,
//       {
//         params: {
//           symbol: symbol.toUpperCase(),
//           limit: 100,
//         },
//         timeout: 5000,
//       }
//     );

//     return data;
//   } catch (error) {
//     console.error(
//       "❌ Binance Futures Order Book Error:",
//       error.response?.status,
//       error.response?.data || error.message
//     );

//     throw error;
//   }
// };

// module.exports = {
//   getOrderBook,
// };


const axios = require("axios");

const config = require("../../config/binannce");

// ================================================
// REST REQUEST CONTROL
// ================================================

const REQUEST_INTERVAL_MS = 1000;
const MAX_QUEUE_SIZE = 1000;

let requestQueue = [];
let processing = false;
let nextRequestTime = 0;
let blockedUntil = 0;

// Same symbol ki duplicate requests share hongi.
const pendingSnapshots = new Map();

const sleep = (ms) =>
  new Promise((resolve) => setTimeout(resolve, ms));

const getRetryAfterMs = (error) => {
  const retryAfter = error.response?.headers?.["retry-after"];

  if (retryAfter) {
    const seconds = Number(retryAfter);

    if (Number.isFinite(seconds)) {
      return Math.max(0, seconds * 1000);
    }

    const date = Date.parse(retryAfter);

    if (Number.isFinite(date)) {
      return Math.max(0, date - Date.now());
    }
  }

  return 0;
};

const updateBlockedUntil = (error) => {
  const status = error.response?.status;

  if (status !== 418 && status !== 429) {
    return;
  }

  const retryAfterMs = getRetryAfterMs(error);

  const message = error.response?.data?.msg || "";

  const banMatch = message.match(/banned until (\d+)/i);

  const banUntil = banMatch
    ? Number(banMatch[1])
    : 0;

  const banDelay = banUntil > Date.now()
    ? banUntil - Date.now()
    : 0;

  // 418 without a usable ban timestamp:
  // conservative fallback, not a guarantee of expiry.
  const fallback = status === 418
    ? 2 * 60 * 1000
    : 1000;

  const delay = Math.max(
    retryAfterMs,
    banDelay,
    fallback
  );

  blockedUntil = Math.max(
    blockedUntil,
    Date.now() + delay
  );

  console.error(
    `🚫 Binance REST paused for ${Math.ceil(delay / 1000)} seconds | HTTP ${status}`
  );
};

// ================================================
// QUEUE PROCESSOR
// ================================================

const processQueue = async () => {
  if (processing) return;

  processing = true;

  try {
    while (requestQueue.length > 0) {
      const waitForBlock = blockedUntil - Date.now();

      if (waitForBlock > 0) {
        await sleep(waitForBlock);
      }

      const waitForRateLimit = nextRequestTime - Date.now();

      if (waitForRateLimit > 0) {
        await sleep(waitForRateLimit);
      }

      const job = requestQueue.shift();

      if (!job) continue;

      try {
        nextRequestTime = Date.now() + REQUEST_INTERVAL_MS;
        const { data } = await axios.get(
          `${config.futuresBaseUrl}/depth`,
          {
            params: {
              symbol: job.symbol,
              limit: 100,
            },
            timeout: 10000,
          }
        );

        job.resolve(data);
      } catch (error) {
        updateBlockedUntil(error);

        job.reject(error);

        console.error(
          "❌ Binance Futures Order Book Error:",
          error.response?.status,
          error.response?.data || error.message
        );
      }
    }
  } finally {
    processing = false;

    // Handle jobs added around processor shutdown.
    if (requestQueue.length > 0) {
      processQueue().catch(console.error);
    }
  }
};

// ================================================
// PUBLIC METHOD
// ================================================

const getOrderBook = (symbol) => {
  const normalizedSymbol = String(symbol || "")
    .trim()
    .toUpperCase();

  if (!normalizedSymbol) {
    return Promise.reject(new Error("Invalid symbol"));
  }

  // Share existing pending request.
  if (pendingSnapshots.has(normalizedSymbol)) {
    return pendingSnapshots.get(normalizedSymbol);
  }

  if (requestQueue.length >= MAX_QUEUE_SIZE) {
    return Promise.reject(
      new Error("Binance order book queue is full")
    );
  }

  const requestPromise = new Promise((resolve, reject) => {
    requestQueue.push({
      symbol: normalizedSymbol,
      resolve,
      reject,
    });

    processQueue().catch((error) => {
      console.error("❌ Order book queue error:", error.message);
    });
  });

  pendingSnapshots.set(
    normalizedSymbol,
    requestPromise
  );

  requestPromise.finally(() => {
    if (pendingSnapshots.get(normalizedSymbol) === requestPromise) {
      pendingSnapshots.delete(normalizedSymbol);
    }
  }).catch(() => {});

  return requestPromise;
};

module.exports = {
  getOrderBook,
};
