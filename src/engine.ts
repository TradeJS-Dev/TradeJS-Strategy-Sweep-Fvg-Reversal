import type { Candle, Direction } from "@tradejs/types";
import type { SweepFvgReversalConfig } from "./config.js";

const BAR = 15 * 60_000;
const HOUR = 4 * BAR;
const SIDES = ["LONG", "SHORT"] as const;
type Bar = Pick<Candle, "timestamp" | "open" | "high" | "low" | "close">;

interface Swing {
  timestamp: number;
  price: number;
  confirmedAt: number;
}

interface Level extends Swing {
  used: boolean;
}

interface Sweep {
  direction: Direction;
  level: Level;
  swing: Swing;
  sweep: Bar;
  extreme: number;
}

interface Break extends Sweep {
  impulse: Bar;
  impulseAtr: number;
  first: Bar;
}

interface Fvg {
  formed: Bar;
  near: number;
  far: number;
}

type Setup =
  | { phase: "waiting" }
  | ({ phase: "awaiting-break" } & Sweep)
  | ({ phase: "awaiting-fvg" } & Break)
  | ({ phase: "awaiting-retest"; fvg: Fvg } & Break);

export interface SweepFvgReversalSignal extends Break {
  fvg: Fvg;
  retest: Bar;
  touch: number;
  atr: number;
}

interface Step {
  phase: Setup["phase"];
  code: string;
  signal?: SweepFvgReversalSignal;
}

const sign = (side: Direction) => (side === "LONG" ? 1 : -1);
const adverse = (bar: Bar, side: Direction) =>
  side === "LONG" ? bar.low : bar.high;
const favorable = (bar: Bar, side: Direction) =>
  side === "LONG" ? bar.high : bar.low;
const opposite = (side: Direction) => (side === "LONG" ? "SHORT" : "LONG");

function pushWindow<T>(items: T[], item: T, limit: number) {
  items.push(item);
  if (items.length > limit) items.shift();
}

function confirmSwing(
  bars: Bar[],
  radius: number,
  side: Direction,
  confirmedAt: number,
): Swing | undefined {
  if (bars.length !== 2 * radius + 1) return;
  const center = bars[radius];
  const price = adverse(center, side);
  if (
    !bars.every(
      (bar) => bar === center || sign(side) * (adverse(bar, side) - price) > 0,
    )
  )
    return;
  return { timestamp: center.timestamp, price, confirmedAt };
}

function isValidBar(bar: Bar) {
  return (
    Number.isSafeInteger(bar.timestamp) &&
    bar.timestamp % BAR === 0 &&
    [bar.open, bar.high, bar.low, bar.close].every(
      (price) => Number.isFinite(price) && price > 0,
    ) &&
    bar.low <= Math.min(bar.open, bar.close) &&
    bar.high >= Math.max(bar.open, bar.close)
  );
}

export function createSweepFvgReversalEngine(config: SweepFvgReversalConfig) {
  const localRadius = config.SWEEP_FVG_LOCAL_SWING_RADIUS;
  const hourlyRadius = config.SWEEP_FVG_CONTEXT_SWING_RADIUS;
  const maxLevelAge = config.SWEEP_FVG_LEVEL_MAX_AGE_BARS * BAR;
  const localBars: Bar[] = [];
  const hourlyBars: Bar[] = [];
  const hourParts: Bar[] = [];
  const ranges: number[] = [];
  const levels: Partial<Record<Direction, Level>> = {};
  const swings: Partial<Record<Direction, Swing>> = {};
  let setup: Setup = { phase: "waiting" };
  let lastTimestamp = -Infinity;

  function status(code: string): Step {
    return { phase: setup.phase, code };
  }

  function cancel(code: string): Step {
    setup = { phase: "waiting" };
    return status(code);
  }

  function resetHistory() {
    localBars.length = hourlyBars.length = hourParts.length = ranges.length = 0;
    for (const side of SIDES) {
      delete levels[side];
      delete swings[side];
    }
    cancel("HISTORY_GAP");
  }

  function updateContext(bar: Bar) {
    if (bar.timestamp % HOUR === 0 || hourParts.length > 0) {
      hourParts.push(bar);
    }

    if (hourParts.length === 4) {
      const hourly = {
        timestamp: hourParts[0].timestamp,
        open: hourParts[0].open,
        high: Math.max(...hourParts.map((part) => part.high)),
        low: Math.min(...hourParts.map((part) => part.low)),
        close: bar.close,
      };
      hourParts.length = 0;
      pushWindow(hourlyBars, hourly, 2 * hourlyRadius + 1);
      for (const side of SIDES) {
        const swing = confirmSwing(
          hourlyBars,
          hourlyRadius,
          side,
          bar.timestamp + BAR,
        );
        if (swing) levels[side] = { ...swing, used: false };
        const level = levels[side];
        if (level && sign(side) * (hourly.close - level.price) < 0)
          delete levels[side];
      }
    }

    for (const side of SIDES) {
      const level = levels[side];
      if (level && bar.timestamp - level.confirmedAt >= maxLevelAge)
        delete levels[side];
    }
  }

  function waitForSweep(bar: Bar, previous: Bar): Step {
    const candidates: Sweep[] = [];
    for (const direction of SIDES) {
      if (!config[direction].enable) continue;
      const level = levels[direction];
      const swing = swings[opposite(direction)];
      const side = sign(direction);
      const extreme = adverse(bar, direction);
      if (
        level &&
        !level.used &&
        level.confirmedAt <= bar.timestamp &&
        swing &&
        side * (previous.close - level.price) >= 0 &&
        side * (extreme - level.price) < 0 &&
        side * (bar.close - level.price) > 0 &&
        side * (swing.price - bar.close) >= 0
      ) {
        candidates.push({ direction, level, swing, sweep: bar, extreme });
      }
    }
    if (candidates.length > 1) return status("COMPETING_SWEEPS");
    if (candidates.length === 0) return status("WAIT_SWEEP");
    setup = { ...candidates[0], phase: "awaiting-break" };
    return status("SWEEP");
  }

  function advance(bar: Bar, previous: Bar, atr: number): Step {
    const active = setup;
    if (active.phase === "waiting") return waitForSweep(bar, previous);
    const { direction } = active;
    const side = sign(direction);
    const edge = adverse(bar, direction);
    if (levels[direction] !== active.level) return cancel("CONTEXT_CHANGED");
    if (side * (edge - active.extreme) < 0)
      return cancel("SWEEP_EXTREME_BROKEN");

    switch (active.phase) {
      case "awaiting-break": {
        if (
          bar.timestamp - active.sweep.timestamp >
          config.SWEEP_FVG_BREAK_MAX_BARS * BAR
        ) {
          return cancel("BREAK_EXPIRED");
        }
        if (side * (bar.close - active.swing.price) <= 0)
          return status("WAIT_BREAK");
        const impulseAtr = atr > 0 ? (side * (bar.close - bar.open)) / atr : 0;
        if (impulseAtr < config.SWEEP_FVG_IMPULSE_MIN_ATR)
          return cancel("WEAK_BREAK");
        setup = {
          ...active,
          phase: "awaiting-fvg",
          impulse: bar,
          impulseAtr,
          first: previous,
        };
        return status("STRUCTURE_BREAK");
      }
      case "awaiting-fvg": {
        const far = favorable(active.first, direction);
        if (side * (edge - far) <= 0) return cancel("NO_IMPULSE_FVG");
        setup = {
          ...active,
          phase: "awaiting-retest",
          fvg: { formed: bar, near: edge, far },
        };
        return status("FVG_FORMED");
      }
      case "awaiting-retest": {
        const { fvg } = active;
        if (
          bar.timestamp - fvg.formed.timestamp >
          config.SWEEP_FVG_RETEST_MAX_BARS * BAR
        ) {
          return cancel("RETEST_EXPIRED");
        }
        if (side * (edge - fvg.far) <= 0) return cancel("FVG_FILLED");
        if (side * (edge - fvg.near) > 0) return status("WAIT_RETEST");
        if (
          side * (bar.close - fvg.near) <= 0 ||
          side * (bar.close - bar.open) <= 0
        ) {
          return cancel("RETEST_REJECTED");
        }
        if (!(atr > 0)) return cancel("RETEST_ATR_UNAVAILABLE");
        levels[direction] = { ...active.level, used: true };
        setup = { phase: "waiting" };
        const { phase: _phase, ...pattern } = active;
        return {
          ...status("RETEST_CONFIRMED"),
          signal: { ...pattern, retest: bar, touch: edge, atr },
        };
      }
    }
  }

  function next(candle: Bar): Step {
    if (!Number.isSafeInteger(candle.timestamp)) {
      resetHistory();
      return status("INVALID_BAR");
    }
    if (candle.timestamp <= lastTimestamp) return status("STALE_BAR");
    const hasGap = candle.timestamp !== lastTimestamp + BAR;
    lastTimestamp = candle.timestamp;

    if (!isValidBar(candle)) {
      resetHistory();
      return status("INVALID_BAR");
    }
    if (hasGap) resetHistory();

    const { timestamp, open, high, low, close } = candle;
    const bar = { timestamp, open, high, low, close };
    const previous = localBars.at(-1);
    const atrPeriod = config.SWEEP_FVG_ATR_PERIOD;
    const atr =
      ranges.length === atrPeriod
        ? ranges.reduce((sum, range) => sum + range, 0) / atrPeriod
        : 0;

    updateContext(bar);
    const result =
      previous && ranges.length === atrPeriod
        ? advance(bar, previous, atr)
        : status(hasGap ? "HISTORY_GAP" : "WARMUP");

    pushWindow(localBars, bar, 2 * localRadius + 1);
    for (const side of SIDES) {
      const swing = confirmSwing(
        localBars,
        localRadius,
        side,
        bar.timestamp + BAR,
      );
      if (swing) swings[side] = swing;
    }
    if (previous) {
      pushWindow(
        ranges,
        Math.max(
          high - low,
          Math.abs(high - previous.close),
          Math.abs(low - previous.close),
        ),
        atrPeriod,
      );
    }
    return result;
  }

  return { next, lastTimestamp: () => lastTimestamp };
}
