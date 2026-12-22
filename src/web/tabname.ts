/**
 * The name of a tab's device. Every open tab is one device and needs a name no other
 * tab has: the name is what stamps are made from, what the saved copies are kept under,
 * and what a message says it is from. It begins with `tab-`, so the copies of a tab can
 * be told from those of the demo's phone and laptop, and the rest is six random
 * letters and digits, so that two tabs almost never draw the same one.
 */
export const TAB_PREFIX = "tab-";

const ALPHABET = "abcdefghijklmnopqrstuvwxyz0123456789";
const RANDOM_PART = 6;
const SHAPE = new RegExp(`^${TAB_PREFIX}[a-z0-9]{${RANDOM_PART}}$`);

/** Make a name from `random`, which gives numbers from 0 up to but not including 1. */
export function makeTabName(random: () => number): string {
  let name = TAB_PREFIX;
  for (let i = 0; i < RANDOM_PART; i++) {
    const at = Math.floor(random() * ALPHABET.length);
    // A generator that strays outside 0..1 must not put anything but a letter or digit in a name.
    name += ALPHABET[Math.min(Math.max(at, 0), ALPHABET.length - 1)];
  }
  return name;
}

/** Whether `text` is a name `makeTabName` could have made. */
export function isTabName(text: unknown): text is string {
  return typeof text === "string" && SHAPE.test(text);
}
