import { createStrategyConfigParser } from "@tradejs/strategy-kit/config";
import type { StrategyConfig } from "@tradejs/types";

export const STRATEGY_NAME = "SweepFvgReversal";

export const defaults = {
  INTERVAL: "15",
  AI_ENABLED: false,
  LONG: { enable: true },
  SHORT: { enable: true },
  MAX_LOSS_VALUE: 1,
  RISK_FEE_RATE: 0.00055,
  RISK_SLIPPAGE_BPS: 0,
  RISK_MARKET_IMPACT_BPS: 0,
  SWEEP_FVG_CONTEXT_SWING_RADIUS: 2,
  SWEEP_FVG_LOCAL_SWING_RADIUS: 2,
  SWEEP_FVG_LEVEL_MAX_AGE_BARS: 96,
  SWEEP_FVG_BREAK_MAX_BARS: 8,
  SWEEP_FVG_RETEST_MAX_BARS: 12,
  SWEEP_FVG_ATR_PERIOD: 14,
  SWEEP_FVG_IMPULSE_MIN_ATR: 1,
  SWEEP_FVG_STOP_ATR_BUFFER: 0.2,
  SWEEP_FVG_TARGET_R: 2,
} satisfies StrategyConfig;

export type SweepFvgReversalConfig = typeof defaults & StrategyConfig;

const parse = createStrategyConfigParser({
  strategyName: STRATEGY_NAME,
  defaults,
});
const positiveIntegers = {
  SWEEP_FVG_CONTEXT_SWING_RADIUS: 12,
  SWEEP_FVG_LOCAL_SWING_RADIUS: 48,
  SWEEP_FVG_LEVEL_MAX_AGE_BARS: 672,
  SWEEP_FVG_BREAK_MAX_BARS: 96,
  SWEEP_FVG_RETEST_MAX_BARS: 96,
  SWEEP_FVG_ATR_PERIOD: 96,
} as const;

export const parseConfig = (input: unknown): SweepFvgReversalConfig => {
  const config = parse(input);
  if (config.INTERVAL !== "15") {
    throw new Error(`${STRATEGY_NAME}.INTERVAL must be "15"`);
  }
  for (const [key, max] of Object.entries(positiveIntegers)) {
    const value = config[key as keyof typeof positiveIntegers];
    if (!Number.isInteger(value) || value < 1 || value > max) {
      throw new Error(
        `${STRATEGY_NAME}.${key} must be an integer from 1 to ${max}`,
      );
    }
  }
  for (const key of [
    "SWEEP_FVG_IMPULSE_MIN_ATR",
    "SWEEP_FVG_STOP_ATR_BUFFER",
    "SWEEP_FVG_TARGET_R",
    "MAX_LOSS_VALUE",
  ] as const) {
    if (!(config[key] > 0))
      throw new Error(`${STRATEGY_NAME}.${key} must be positive`);
  }
  for (const key of [
    "RISK_FEE_RATE",
    "RISK_SLIPPAGE_BPS",
    "RISK_MARKET_IMPACT_BPS",
  ] as const) {
    if (config[key] < 0)
      throw new Error(`${STRATEGY_NAME}.${key} must be nonnegative`);
  }
  return config;
};
