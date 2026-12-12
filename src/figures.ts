import type {
  StrategyEntryModelFigures,
  StrategyFigureLine,
  StrategyFigurePoints,
} from "@tradejs/types";
import type { SweepFvgReversalSignal } from "./engine.js";

export function buildSweepFvgReversalFigures(
  signal: SweepFvgReversalSignal,
  entry: number,
  stop: number,
  target: number,
): StrategyEntryModelFigures {
  const { level, swing, sweep, impulse, fvg, retest } = signal;
  const color = signal.direction === "LONG" ? "#16a34a" : "#dc2626";
  const point = (timestamp: number, value: number) => ({ timestamp, value });
  const horizontal = (
    kind: string,
    start: number,
    end: number,
    value: number,
    color: string,
  ): StrategyFigureLine => ({
    kind,
    points: [point(start, value), point(end, value)],
    color,
    width: 1,
    style: "dashed",
  });
  const marker = (
    kind: string,
    timestamp: number,
    value: number,
    color: string,
  ): StrategyFigurePoints => ({
    kind,
    points: [point(timestamp, value)],
    color,
    radius: 4,
  });

  return {
    lines: [
      horizontal(
        "sweep_fvg_source_level",
        level.confirmedAt,
        retest.timestamp,
        level.price,
        "#a855f7",
      ),
      horizontal(
        "sweep_fvg_structure_level",
        swing.confirmedAt,
        impulse.timestamp,
        swing.price,
        "#f59e0b",
      ),
      {
        kind: "sweep_fvg_impulse",
        points: [
          point(impulse.timestamp, impulse.open),
          point(impulse.timestamp, impulse.close),
        ],
        color,
        width: 3,
      },
      horizontal(
        "sweep_fvg_stop",
        sweep.timestamp,
        retest.timestamp,
        stop,
        "#dc2626",
      ),
      horizontal(
        "sweep_fvg_target",
        impulse.timestamp,
        retest.timestamp,
        target,
        "#16a34a",
      ),
    ],
    points: [
      marker("sweep_fvg_hourly_swing", level.timestamp, level.price, "#a855f7"),
      marker("sweep_fvg_sweep", sweep.timestamp, signal.extreme, "#a855f7"),
      marker("sweep_fvg_local_swing", swing.timestamp, swing.price, "#f59e0b"),
      marker("sweep_fvg_retest", retest.timestamp, signal.touch, color),
      marker("sweep_fvg_entry", retest.timestamp, entry, color),
    ],
    zones: [
      {
        kind: "sweep_fvg_gap",
        start: point(fvg.formed.timestamp, Math.max(fvg.near, fvg.far)),
        end: point(retest.timestamp, Math.min(fvg.near, fvg.far)),
        color: "rgba(59,130,246,0.12)",
        borderColor: "rgba(59,130,246,0.55)",
      },
    ],
  };
}
