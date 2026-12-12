import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createTestSuite } from "@tradejs/core/grid";
import { strategyEntries } from "../dist/index.js";

const [strategy] = strategyEntries;
const adapter = strategy.manifest.aiAdapter;
const model = JSON.parse(
  readFileSync(new URL("../src/ridge-model.json", import.meta.url)),
);
const timestamp = model.cutoff;
const setup = {
  sweepDepthAtr: 0.6,
  fvgWidthAtr: 0.8,
  impulseAtr: 1.4,
  plannedStopDistancePct: 8,
  sourceConfirmedAt: timestamp - 2 * 3_600_000,
};

function evaluate(features, overrides = {}) {
  const signal = {
    direction: "SHORT",
    timestamp,
    additionalIndicators: { sweepFvgReversal: features },
    ...overrides,
  };
  return adapter.buildPayload({
    signal,
    basePayload: { additionalIndicators: { preserved: true } },
  }).additionalIndicators;
}

test("local runtime uses Ridge only with explicit AI opt-in", () => {
  const defaults = strategy.parseConfig({});
  assert.equal(adapter.mapEntryRuntimeFromConfig(defaults).enabled, false);
  assert.deepEqual(
    adapter.mapEntryRuntimeFromConfig(
      strategy.parseConfig({ AI_ENABLED: true }),
    ),
    { enabled: true, mode: "gate", minQuality: 4 },
  );
  assert.throws(() => strategy.parseConfig({ AI_ENABLED: "true" }));
});

test("Ridge returns q4 just above the approval boundary and q3 below it", () => {
  const reference = evaluate({ ...setup, plannedStopDistancePct: 0 });
  const sensitivity = model.coefficients[4] / model.scale[3];
  const cutoffPct = Math.expm1(
    (model.threshold - reference.sweepFvgRidge.expectedNetPnlAtRisk10) /
      sensitivity,
  );
  const below = evaluate({
    ...setup,
    plannedStopDistancePct: cutoffPct - 1e-8,
  });
  const above = evaluate({
    ...setup,
    plannedStopDistancePct: cutoffPct + 1e-8,
  });
  assert.equal(below.approvalAllowedNow, false);
  assert.equal(below.deterministicQuality, 3);
  assert.deepEqual(below.approvalBlockReasons, ["RIDGE_NEGATIVE_EXPECTANCY"]);
  assert.equal(above.approvalAllowedNow, true);
  assert.equal(above.deterministicQuality, 4);
  assert.deepEqual(above.approvalBlockReasons, []);
  assert.equal(above.preserved, true);
  assert(above.sweepFvgRidge.expectedNetPnlAtRisk10 >= model.threshold);
});

test("rejects LONG, scores before calibration and invalid signal-time features", () => {
  const blocked = [
    [evaluate(setup, { direction: "LONG" }), "RIDGE_SHORT_ONLY"],
    [
      evaluate(setup, { timestamp: timestamp - 1 }),
      "RIDGE_BEFORE_TRAINING_CUTOFF",
    ],
    [
      evaluate({ ...setup, sourceConfirmedAt: timestamp + 1 }),
      "RIDGE_INVALID_FEATURES",
    ],
    [evaluate({ ...setup, fvgWidthAtr: null }), "RIDGE_INVALID_FEATURES"],
    [evaluate({ ...setup, impulseAtr: Infinity }), "RIDGE_INVALID_FEATURES"],
    [evaluate(undefined), "RIDGE_INVALID_FEATURES"],
    [
      evaluate({ ...setup, sweepDepthAtr: 0.35 - 1e-9 }),
      "RIDGE_SWEEP_TOO_SHALLOW",
    ],
  ];
  for (const [result, reason] of blocked) {
    assert.equal(result.approvalAllowedNow, false);
    assert.deepEqual(result.approvalBlockReasons, [reason]);
    assert.equal(result.sweepFvgRidge.expectedNetPnlAtRisk10, null);
  }
  assert.equal(
    evaluate({ ...setup, sweepDepthAtr: 0.35 }).approvalAllowedNow,
    true,
  );
});

test("research grid uses the same local gate before simulated entry", () => {
  const grid = JSON.parse(
    readFileSync(new URL("../backtest/short-ridge.json", import.meta.url)),
  );
  const [entry] = createTestSuite(
    "root",
    ["BTCUSDT"],
    "SweepFvgReversal",
    grid,
    "bybit",
    "15",
  );
  const { RESEARCH_ENTRY_POLICY: policy, ...params } = entry.strategyConfig;
  const config = strategy.parseConfig(params);
  assert.equal(config.LONG.enable, false);
  assert.equal(config.SHORT.enable, true);
  assert.equal(config.MAX_LOSS_VALUE, 10);
  assert.equal(policy.mode, "current-gate");
  assert.equal(policy.minQuality, 4);
});
