import { defineStrategyPlugin } from "@tradejs/core/config";
import type { ValidatedStrategyRegistryEntry } from "@tradejs/strategy-kit/config";
import {
  defaults,
  parseConfig,
  STRATEGY_NAME,
  type SweepFvgReversalConfig,
} from "./config.js";
import { sweepFvgReversalAiAdapter } from "./ai.js";
import { createSweepFvgReversalCore } from "./core.js";

const strategyEntry: ValidatedStrategyRegistryEntry<SweepFvgReversalConfig> = {
  defaults,
  parseConfig,
  manifest: { name: STRATEGY_NAME, aiAdapter: sweepFvgReversalAiAdapter },
  createCore: createSweepFvgReversalCore,
};

export const strategyEntries = defineStrategyPlugin({
  strategyEntries: [strategyEntry],
}).strategyEntries;

export { STRATEGY_NAME, type SweepFvgReversalConfig };
export default defineStrategyPlugin({ strategyEntries });
