/** The level stage shared by sounds and songs: the gain to apply and whether the limiter runs. */
import type { Level } from "./sfx.ts";

export interface LevelPlan {
  gainDb: number;
  /** dB the loudness target is missed by, because peaks reach the ceiling first and the limiter is off. */
  shortfallDb: number;
  /** Run the limiter after the gain. */
  limit: boolean;
  /** Gain reduction the limiter needs at the loudest peak (0 when it is off). */
  limiterDb: number;
}

/**
 * Plans the level stage from the mix as rendered (before any gain): its peak and its loudness.
 * "loudness" brings it to the target, stopping at the ceiling unless level.limit lets the limiter take
 * the peaks; "peak" puts the peak at the ceiling (master.gain may lower it); "off" applies master.gain.
 * fixedGainDb skips the levelling (song clips play at main's gain); the limiter still runs if allowed.
 */
export function planLevel(level: Level, masterGain: number, peakDb: number, lufs: number, fixedGainDb?: number): LevelPlan {
  const sounding = Number.isFinite(peakDb);
  const toCeiling = level.ceiling - peakDb;
  let gainDb = masterGain;
  let shortfallDb = 0;
  let limit = false;
  if (fixedGainDb !== undefined) {
    gainDb = fixedGainDb;
    limit = level.limit && sounding && gainDb > toCeiling;
  } else if (sounding && level.mode === "loudness") {
    const toTarget = level.target + masterGain - lufs;
    if (toTarget > toCeiling + 0.05) {
      if (level.limit) {
        gainDb = toTarget;
        limit = true;
      } else {
        gainDb = toCeiling;
        shortfallDb = toTarget - toCeiling;
      }
    } else gainDb = toTarget;
  } else if (sounding && level.mode === "peak") {
    gainDb = toCeiling + Math.min(0, masterGain);
  }
  return { gainDb, shortfallDb, limit, limiterDb: limit ? Math.max(0, gainDb - toCeiling) : 0 };
}
