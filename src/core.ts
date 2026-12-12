import { buildStructureRiskPlan } from "@tradejs/strategy-kit/risk";
import type { CreateStrategyCore } from "@tradejs/types";
import type { SweepFvgReversalConfig } from "./config.js";
import { createSweepFvgReversalEngine } from "./engine.js";
import { buildSweepFvgReversalFigures } from "./figures.js";

export const createSweepFvgReversalCore: CreateStrategyCore<
  SweepFvgReversalConfig
> = ({ config, data, strategyApi }) => {
  const engine = createSweepFvgReversalEngine(config);
  const skip = (reason: string) => strategyApi.skip(`SWEEP_FVG_${reason}`);

  return async (candle) => {
    // Preload only history preceding this decision, including bars on which
    // runtime hooks or delayed execution bypassed the core.
    let index = data.length - 1;
    const lastTimestamp = engine.lastTimestamp();
    while (index >= 0 && data[index].timestamp > lastTimestamp) index--;
    for (index++; index < data.length; index++) {
      if (data[index].timestamp >= candle.timestamp) break;
      engine.next(data[index]);
    }
    const { signal, code } = engine.next(candle);
    if (!signal) return skip(code);
    if (await strategyApi.getCurrentPosition()) return skip("POSITION_EXISTS");

    const { currentPrice, timestamp } =
      await strategyApi.getDecisionPriceContext();
    const side = signal.direction === "LONG" ? 1 : -1;
    const stop =
      signal.extreme - side * signal.atr * config.SWEEP_FVG_STOP_ATR_BUFFER;
    if (
      timestamp !== candle.timestamp ||
      !(stop > 0) ||
      !(side * (currentPrice - stop) > 0)
    ) {
      return skip("INVALID_STOP");
    }

    const plan = buildStructureRiskPlan({
      currentPrice,
      direction: signal.direction,
      stopLossPrice: stop,
      targetR: config.SWEEP_FVG_TARGET_R,
      maxLossValue: config.MAX_LOSS_VALUE,
      feeRate: config.RISK_FEE_RATE,
      slippageBps: config.RISK_SLIPPAGE_BPS + config.RISK_MARKET_IMPACT_BPS,
    });
    if (
      !Number.isFinite(plan.takeProfitPrice) ||
      !(plan.takeProfitPrice > 0) ||
      !Number.isFinite(plan.qty) ||
      !(plan.qty > 0)
    ) {
      return skip("INVALID_RISK_PLAN");
    }

    const atr =
      Math.abs(stop - signal.extreme) / config.SWEEP_FVG_STOP_ATR_BUFFER;
    return strategyApi.entry({
      code: `SWEEP_FVG_RETEST_${signal.direction}`,
      direction: signal.direction,
      additionalIndicators: {
        sweepFvgReversal: {
          sourceLevel: signal.level.price,
          sourceConfirmedAt: signal.level.confirmedAt,
          sweepExtreme: signal.extreme,
          structureLevel: signal.swing.price,
          structureConfirmedAt: signal.swing.confirmedAt,
          impulseAtr: signal.impulseAtr,
          plannedStopDistancePct:
            (100 * Math.abs(currentPrice - stop)) / currentPrice,
          ...(atr > 0 && Number.isFinite(atr)
            ? {
                sweepDepthAtr:
                  Math.abs(signal.extreme - signal.level.price) / atr,
                fvgWidthAtr: Math.abs(signal.fvg.near - signal.fvg.far) / atr,
              }
            : {}),
          fvgNear: signal.fvg.near,
          fvgFar: signal.fvg.far,
        },
      },
      figures: buildSweepFvgReversalFigures(
        signal,
        currentPrice,
        stop,
        plan.takeProfitPrice,
      ),
      orderPlan: {
        positionIntent: "open",
        qty: plan.qty,
        stopLossPrice: stop,
        takeProfits: [{ price: plan.takeProfitPrice, rate: 1 }],
      },
    });
  };
};
