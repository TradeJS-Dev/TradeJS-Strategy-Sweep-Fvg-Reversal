import type { StrategyAiAdapter } from "@tradejs/types";
import model from "./ridge-model.json" with { type: "json" };

const minSweepDepthAtr = 0.35;

const asRecord = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

function evaluate(direction: string, timestamp: number, inputs: unknown) {
  if (direction !== "SHORT") return { reason: "RIDGE_SHORT_ONLY" };
  if (!isFiniteNumber(timestamp) || timestamp < model.cutoff) {
    return { reason: "RIDGE_BEFORE_TRAINING_CUTOFF" };
  }

  const setup = asRecord(inputs);
  const sourceConfirmedAt = setup?.sourceConfirmedAt;
  const values = [
    setup?.sweepDepthAtr,
    setup?.fvgWidthAtr,
    setup?.impulseAtr,
    setup?.plannedStopDistancePct,
    isFiniteNumber(sourceConfirmedAt)
      ? (timestamp - sourceConfirmedAt) / 3_600_000
      : undefined,
  ];
  if (
    !values.every(
      (value): value is number => isFiniteNumber(value) && value >= 0,
    )
  ) {
    return { reason: "RIDGE_INVALID_FEATURES" };
  }
  if (values[0] < minSweepDepthAtr)
    return { reason: "RIDGE_SWEEP_TOO_SHALLOW" };

  const score = values.reduce(
    (total, value, index) =>
      total +
      (model.coefficients[index + 1] *
        (Math.log1p(value) - model.mean[index])) /
        model.scale[index],
    model.coefficients[0],
  );
  return score >= model.threshold
    ? { score }
    : { score, reason: "RIDGE_NEGATIVE_EXPECTANCY" };
}

export const sweepFvgReversalAiAdapter: StrategyAiAdapter = {
  mapEntryRuntimeFromConfig: (config) => ({
    enabled: config.AI_ENABLED === true,
    mode: "gate",
    minQuality: 4,
  }),
  buildPayload: ({ signal, basePayload }) => {
    const { score, reason } = evaluate(
      signal.direction,
      signal.timestamp,
      signal.additionalIndicators?.sweepFvgReversal,
    );
    const approvalAllowedNow = !reason;
    return {
      ...basePayload,
      additionalIndicators: {
        ...asRecord(basePayload.additionalIndicators),
        approvalAllowedNow,
        deterministicQuality: approvalAllowedNow ? 4 : 3,
        approvalBlockReasons: reason ? [reason] : [],
        sweepFvgRidge: { expectedNetPnlAtRisk10: score ?? null },
      },
    };
  },
};
