import { describeDuration } from "../duration";
import type { ClockGap } from "./device";

/** Names for a sentence: "a", "a and b", "a, b and c", "a, b, c and 2 more". */
export function nameList(names: readonly string[]): string {
  if (names.length <= 1) return names.join("");
  if (names.length <= 3) return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
  return `${names.slice(0, 3).join(", ")} and ${names.length - 3} more`;
}

function furthest(gaps: readonly ClockGap[]): ClockGap {
  return gaps.reduce((most, gap) => (gap.aheadBy > most.aheadBy ? gap : most));
}

/**
 * What the page says when this device refused changes because they were stamped too far ahead of
 * its own clock. Nothing when it refused none. It does not say which clock is wrong, because
 * nothing here knows.
 */
export function refusedMessage(gaps: readonly ClockGap[]): string {
  if (gaps.length === 0) return "";
  if (gaps.length === 1) {
    const gap = gaps[0]!;
    return (
      `Changes from ${gap.device} were left out: its clock is ${describeDuration(gap.aheadBy)} ahead of this one, ` +
      `and this device allows ${describeDuration(gap.limit)}. Check the date and time on both.`
    );
  }
  const most = furthest(gaps);
  return (
    `Changes from ${gaps.length} devices (${nameList(gaps.map((gap) => gap.device))}) were left out: their clocks are ` +
    `too far ahead of this one, up to ${describeDuration(most.aheadBy)}. Check the date and time on this device and on them.`
  );
}

/**
 * What the page says when other devices would not take in this device's changes. The gap is
 * measured by the device that refused, so it is how far ahead this device's stamps looked to it.
 */
export function refusedByMessage(gaps: readonly ClockGap[]): string {
  if (gaps.length === 0) return "";
  if (gaps.length === 1) {
    const gap = gaps[0]!;
    return (
      `${gap.device} would not take in this device's changes: they looked ${describeDuration(gap.aheadBy)} ahead of its clock, ` +
      `and it allows ${describeDuration(gap.limit)}. Check the date and time on this device.`
    );
  }
  const most = furthest(gaps);
  return (
    `${gaps.length} devices (${nameList(gaps.map((gap) => gap.device))}) would not take in this device's changes: they looked ` +
    `up to ${describeDuration(most.aheadBy)} ahead of their clocks. Check the date and time on this device.`
  );
}
