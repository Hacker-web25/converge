/** The longest item text, in characters (not in UTF-16 units: an emoji counts once). */
export const MAX_TEXT_LENGTH = 200;

/** What was wrong with a text that is not a fit for an item. */
export type TextProblem = "empty" | "too-long";

export type TextCheck =
  | { readonly ok: true; readonly text: string }
  | { readonly ok: false; readonly problem: TextProblem; readonly message: string };

/** The sentence that says an item's text is too long. */
export function tooLongMessage(length: number): string {
  return `An item can have at most ${MAX_TEXT_LENGTH} characters; this one has ${length}.`;
}

/** Characters in a text, as a person counts them. */
export function lengthOf(text: string): number {
  return [...text].length;
}

/**
 * Check what someone typed as an item's text, and clean it: spaces around it go, and
 * what is left must not be empty or longer than `MAX_TEXT_LENGTH`.
 */
export function checkItemText(typed: string): TextCheck {
  const text = typed.trim();
  if (text === "") return { ok: false, problem: "empty", message: "Write something first." };
  const length = lengthOf(text);
  if (length > MAX_TEXT_LENGTH) return { ok: false, problem: "too-long", message: tooLongMessage(length) };
  return { ok: true, text };
}
