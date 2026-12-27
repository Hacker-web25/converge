const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/**
 * A length of time written for a person: the largest unit that fits and the one below it, left
 * out when it is zero. `45_000` is "45 s", `3_720_000` is "1 h 2 min", `90_000_000` is "1 d 1 h",
 * and `86_400_000 * 2 + 300_000` is "2 d" because the hours between are none and the minutes
 * are too small to be worth saying. Whole seconds only; anything shorter is "under 1 s".
 * A length that is negative, or not a finite number, has no words.
 */
export function describeDuration(milliseconds: number): string {
  if (!Number.isFinite(milliseconds) || milliseconds < 0) {
    throw new RangeError(`a length of time is 0 or more and finite, got ${String(milliseconds)}`);
  }
  const whole = Math.floor(milliseconds);
  if (whole < SECOND) return "under 1 s";
  const parts: ReadonlyArray<readonly [number, string]> = [
    [Math.floor(whole / DAY), "d"],
    [Math.floor((whole % DAY) / HOUR), "h"],
    [Math.floor((whole % HOUR) / MINUTE), "min"],
    [Math.floor((whole % MINUTE) / SECOND), "s"],
  ];
  const first = parts.findIndex(([count]) => count > 0);
  const [count, unit] = parts[first]!;
  const next = parts[first + 1];
  return next && next[0] > 0 ? `${count} ${unit} ${next[0]} ${next[1]}` : `${count} ${unit}`;
}
