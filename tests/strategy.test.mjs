import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createTestSuite } from "@tradejs/core/grid";
import test from "node:test";
import plugin, { STRATEGY_NAME, strategyEntries } from "../dist/index.js";

const barMs = 900_000;
const epoch = 1_800_000_000_000;
const [strategy] = strategyEntries;
const fixture = [
  [106, 113, 100, 105],
  [105, 116, 102, 110],
  [110, 114, 104, 107],
  [107, 112, 103, 105],
  [105, 113, 101, 105],
  [105, 108, 90, 99],
  [99, 108, 95, 102],
  [102, 109, 96, 101],
  [101, 118, 96, 106],
  [106, 107, 97, 102],
  [102, 110, 98, 103],
  [103, 105, 99, 102],
  [96, 102, 89, 99],
  [99, 116, 98, 115],
  [115, 119, 107, 117],
  [108, 117, 105, 114],
];

const toCandle = ([open, high, low, close], index, mirror = false) => ({
  timestamp: epoch + index * barMs,
  open: mirror ? 220 - open : open,
  high: mirror ? 220 - low : high,
  low: mirror ? 220 - high : low,
  close: mirror ? 220 - close : close,
  dt: "",
  volume: 0,
  turnover: 0,
});

async function runner(overrides = {}, { position = null, data = [] } = {}) {
  let decisionBar;
  const core = await strategy.createCore({
    config: strategy.parseConfig({
      SWEEP_FVG_CONTEXT_SWING_RADIUS: 1,
      SWEEP_FVG_LOCAL_SWING_RADIUS: 1,
      SWEEP_FVG_ATR_PERIOD: 3,
      RISK_FEE_RATE: 0,
      ...overrides,
    }),
    data,
    strategyApi: {
      skip: (code) => ({ kind: "skip", code }),
      getCurrentPosition: async () => position,
      getDecisionPriceContext: async () => ({
        timestamp: decisionBar.timestamp,
        currentPrice: decisionBar.close,
      }),
      entry: async (params) => ({ kind: "entry", ...params }),
    },
  });
  return (bar) => {
    decisionBar = bar;
    return core(bar, bar);
  };
}

async function replay(run, prices = fixture, mirror = false) {
  const result = [];
  for (const [index, bar] of prices.entries()) {
    result.push(await run(toCandle(bar, index, mirror)));
  }
  return result;
}

test("exports a single strict plugin and the cache-only grid resolves to one config", () => {
  assert.equal(STRATEGY_NAME, "SweepFvgReversal");
  assert.deepEqual(plugin.strategyEntries, strategyEntries);
  assert.equal(strategyEntries.length, 1);
  const require = createRequire(import.meta.url);
  assert.equal(
    require("@tradejs/strategy-sweep-fvg-reversal").strategyEntries[0].manifest
      .name,
    STRATEGY_NAME,
  );
  assert.equal(strategy.manifest.name, STRATEGY_NAME);
  assert.deepEqual(strategy.parseConfig({}), strategy.defaults);
  for (const invalid of [
    { INTERVAL: "60" },
    { SWEEP_FVG_BREAK_MAX_BARS: 0 },
    { SWEEP_FVG_CONTEXT_SWING_RADIUS: 1.5 },
    { SWEEP_FVG_ATR_PERIOD: 100 },
    { SWEEP_FVG_TARGET_R: Infinity },
    { SWEEP_FVG_STOP_ATR_BUFFER: 0 },
    { SWEEP_FVG_STOP_ATR_BUFFR: 1 },
    { LONG: { enable: "yes" } },
  ])
    assert.throws(() => strategy.parseConfig(invalid), /SweepFvgReversal/);

  const grid = JSON.parse(
    readFileSync(new URL("../backtest/baseline.json", import.meta.url)),
  );
  const suite = createTestSuite(
    "root",
    ["BTCUSDT"],
    STRATEGY_NAME,
    grid,
    "bybit",
    "15",
  );
  assert.equal(suite.length, 1);
  assert.deepEqual(strategy.parseConfig(suite[0].strategyConfig), {
    ...strategy.defaults,
    MAX_LOSS_VALUE: 10,
  });
});

for (const direction of ["LONG", "SHORT"]) {
  test(`${direction}: sweep, break, FVG on its third close and entry on a later close`, async () => {
    const run = await runner();
    const mirror = direction === "SHORT";
    const results = await replay(run, fixture, mirror);
    const snapshot = results.at(-1).additionalIndicators.sweepFvgReversal;
    for (const field of [
      "sweepDepthAtr",
      "fvgWidthAtr",
      "plannedStopDistancePct",
    ]) {
      assert(Number.isFinite(snapshot[field]) && snapshot[field] > 0);
    }

    assert.deepEqual(
      results.slice(12).map(({ code }) => code),
      [
        "SWEEP_FVG_SWEEP",
        "SWEEP_FVG_STRUCTURE_BREAK",
        "SWEEP_FVG_FVG_FORMED",
        `SWEEP_FVG_RETEST_${direction}`,
      ],
    );
    assert.ok(results.slice(0, 15).every(({ kind }) => kind === "skip"));
    const decision = results[15];
    const { stopLossPrice, takeProfits, qty, positionIntent } =
      decision.orderPlan;
    const price = toCandle(fixture[15], 15, mirror).close;
    const side = mirror ? -1 : 1;
    const expectedAtr = (13 + 18 + 12) / 3;
    assert.equal(stopLossPrice, (mirror ? 131 : 89) - side * 0.2 * expectedAtr);
    assert.equal(
      takeProfits[0].price,
      price + side * 2 * Math.abs(price - stopLossPrice),
    );
    assert.equal(qty, 1 / Math.abs(price - stopLossPrice));
    assert.equal(positionIntent, "open");
    assert.equal(decision.figures.points.length, 5);
    assert.equal(decision.figures.lines.length, 5);
    assert.equal(decision.figures.zones[0].start.timestamp, epoch + 14 * barMs);
    assert.equal(decision.figures.zones[0].end.timestamp, epoch + 15 * barMs);
    assert.equal(
      (await run(toCandle(fixture[15], 15, mirror))).code,
      "SWEEP_FVG_STALE_BAR",
    );
  });
}

test("an hourly swing cannot be swept on the candle that confirms it", async () => {
  const prices = fixture.slice(0, 12);
  // A low below 90 here would destroy the candidate pivot. Verify both the
  // earlier candidate and the later sweep after a real confirmation.
  prices[9] = [106, 107, 89, 102];
  const results = await replay(await runner(), [
    ...prices,
    ...fixture.slice(12),
  ]);
  assert.equal(results[9].code, "SWEEP_FVG_WAIT_SWEEP");
  assert.equal(results[12].code, "SWEEP_FVG_WAIT_SWEEP");

  const confirmingBarSweep = fixture.slice(0, 12);
  confirmingBarSweep[11] = [103, 105, 89, 102];
  assert.equal(
    (await replay(await runner(), confirmingBarSweep))[11].code,
    "SWEEP_FVG_WAIT_SWEEP",
  );
});

test("freezes the opposite local swing confirmed before the sweep", async () => {
  const results = await replay(await runner(), fixture);
  const context = results[15].additionalIndicators.sweepFvgReversal;
  assert.equal(context.sourceConfirmedAt, epoch + 12 * barMs);
  assert.equal(context.structureLevel, 110);
  assert.equal(context.structureConfirmedAt, epoch + 12 * barMs);
  const prices = fixture.slice();
  prices[10] = [102, 104, 98, 103];
  prices[11] = [103, 110, 99, 102];
  // The high of 110 is confirmed by the sweep candle. The previously
  // confirmed high of 118 stays frozen, and 115 cannot break it.
  assert.equal(
    (await replay(await runner(), prices))[13].code,
    "SWEEP_FVG_WAIT_BREAK",
  );
});

test("a previous gap or a later unrelated gap cannot complete the setup", async () => {
  const prices = fixture.slice(0, 14);
  prices.push([115, 119, 102, 117], [119, 122, 118, 120], [117, 122, 114, 121]);
  const results = await replay(await runner(), prices);
  assert.equal(results[13].code, "SWEEP_FVG_STRUCTURE_BREAK");
  assert.equal(results[14].code, "SWEEP_FVG_NO_IMPULSE_FVG");
  assert.ok(results.every(({ kind }) => kind !== "entry"));
});

test("a weak first close through structure cancels the setup", async () => {
  const prices = fixture.slice();
  prices[13] = [111, 116, 98, 112];
  assert.equal(
    (await replay(await runner(), prices))[13].code,
    "SWEEP_FVG_WEAK_BREAK",
  );
});

test("the structure, level and retest deadlines expire independently", async () => {
  const slowBreak = fixture.slice();
  slowBreak[13] = [99, 106, 98, 105];
  assert.equal(
    (await replay(await runner({ SWEEP_FVG_BREAK_MAX_BARS: 1 }), slowBreak))[14]
      .code,
    "SWEEP_FVG_BREAK_EXPIRED",
  );
  const slowRetest = [
    ...fixture.slice(0, 15),
    [117, 119, 111, 114],
    fixture[15],
  ];
  assert.equal(
    (
      await replay(await runner({ SWEEP_FVG_RETEST_MAX_BARS: 1 }), slowRetest)
    )[16].code,
    "SWEEP_FVG_RETEST_EXPIRED",
  );
  assert.equal(
    (await replay(await runner({ SWEEP_FVG_LEVEL_MAX_AGE_BARS: 2 })))[14].code,
    "SWEEP_FVG_CONTEXT_CHANGED",
  );
});

test("a new hourly swing supersedes the pending setup", async () => {
  const prices = [
    ...fixture.slice(0, 15),
    ...Array.from({ length: 5 }, () => [117, 119, 111, 114]),
    fixture[15],
  ];
  const results = await replay(await runner(), prices);
  assert.equal(results[18].code, "SWEEP_FVG_WAIT_RETEST");
  assert.equal(results[19].code, "SWEEP_FVG_CONTEXT_CHANGED");
  assert.ok(results.every(({ kind }) => kind !== "entry"));
});

test("a break of the sweep extreme or full traversal of FVG takes precedence", async () => {
  const prices = fixture.slice();
  prices[13] = [99, 116, 88, 115];
  assert.equal(
    (await replay(await runner(), prices))[13].code,
    "SWEEP_FVG_SWEEP_EXTREME_BROKEN",
  );
  prices[13] = fixture[13];
  prices[15] = [108, 117, 102, 114];
  assert.equal(
    (await replay(await runner(), prices))[15].code,
    "SWEEP_FVG_FVG_FILLED",
  );
  prices[15] = [100, 101, 96, 99];
  assert.equal(
    (await replay(await runner(), prices))[15].code,
    "SWEEP_FVG_FVG_FILLED",
  );
});

const secondAttempt = [
  [104, 105, 88.5, 101],
  [101, 128, 99, 125],
  [125, 129, 110, 126],
  [112, 121, 108, 119],
];

test("a failed first touch cannot be retried, but a fresh sweep can recover", async () => {
  const failedRetest = [...fixture.slice(0, 15), [112, 116, 105, 106]];
  const results = await replay(await runner(), [
    ...failedRetest,
    ...secondAttempt,
  ]);
  assert.equal(results[15].code, "SWEEP_FVG_RETEST_REJECTED");
  assert.equal(results[16].code, "SWEEP_FVG_SWEEP");
  assert.equal(results[19].code, "SWEEP_FVG_RETEST_LONG");

  const laterTouch = await replay(await runner(), [
    ...failedRetest,
    fixture[15],
  ]);
  assert.equal(laterTouch[16].code, "SWEEP_FVG_WAIT_SWEEP");
});

test("one entry per hourly level even with another sweep, or when a position blocks entry", async () => {
  for (const position of [null, { price: 99, qty: 1, direction: "SHORT" }]) {
    const results = await replay(await runner({}, { position }), [
      ...fixture,
      ...secondAttempt,
    ]);
    assert.equal(
      results[15].code,
      position ? "SWEEP_FVG_POSITION_EXISTS" : "SWEEP_FVG_RETEST_LONG",
    );
    assert.equal(results[16].code, "SWEEP_FVG_WAIT_SWEEP");
    assert.ok(results.slice(16).every(({ kind }) => kind !== "entry"));
  }
});

test("competing sweeps on the same candle produce no setup", async () => {
  const prices = fixture.slice(0, 13);
  prices[4] = [105, 130, 101, 105];
  prices[12] = [96, 131, 89, 102];
  assert.equal(
    (await replay(await runner(), prices))[12].code,
    "SWEEP_FVG_COMPETING_SWEEPS",
  );
});

test("a missing bar cancels pending state and complete new history restores it", async () => {
  const run = await runner();
  await replay(run, fixture.slice(0, 14));
  assert.equal(
    (await run(toCandle(fixture[15], 15))).code,
    "SWEEP_FVG_HISTORY_GAP",
  );
  let result;
  for (const [index, bar] of fixture.entries()) {
    result = await run(toCandle(bar, index + 16));
  }
  assert.equal(result.code, "SWEEP_FVG_RETEST_LONG");
});

test("preload replays causally and does not issue historical entries", async () => {
  const data = fixture.map((bar, index) => toCandle(bar, index));
  const run = await runner({}, { data });
  assert.equal((await run(data[14])).code, "SWEEP_FVG_FVG_FORMED");
  assert.equal((await run(data[15])).code, "SWEEP_FVG_RETEST_LONG");
  const restarted = await runner({}, { data });
  assert.equal(
    (await restarted(toCandle(secondAttempt[0], 16))).code,
    "SWEEP_FVG_WAIT_SWEEP",
  );
});

test("an hourly close through the source level invalidates the setup", async () => {
  const prices = fixture.slice();
  prices[15] = [108, 117, 89.25, 89.5];
  const results = await replay(await runner(), prices);
  assert.equal(results[15].code, "SWEEP_FVG_CONTEXT_CHANGED");
});

test("an opposite sweep cannot displace an active setup", async () => {
  const prices = fixture.slice();
  prices[4] = [105, 130, 101, 105];
  prices[13] = [99, 131, 98, 115];
  const results = await replay(await runner(), prices);
  assert.equal(results[13].code, "SWEEP_FVG_STRUCTURE_BREAK");
  assert.equal(results[15].code, "SWEEP_FVG_RETEST_LONG");
});

test("flat candles do not pause price and time invalidation", async () => {
  const prices = [
    ...fixture.slice(0, 15),
    [117, 117, 117, 117],
    [117, 117, 117, 117],
    fixture[15],
  ];
  const overrides = { SWEEP_FVG_ATR_PERIOD: 1 };
  const failed = await replay(await runner(overrides), prices);
  assert.equal(failed[17].code, "SWEEP_FVG_RETEST_ATR_UNAVAILABLE");
  const expired = await replay(
    await runner({ ...overrides, SWEEP_FVG_RETEST_MAX_BARS: 2 }),
    prices,
  );
  assert.equal(expired[17].code, "SWEEP_FVG_RETEST_EXPIRED");
});
