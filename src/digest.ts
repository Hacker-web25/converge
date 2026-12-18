import type { ChecklistState } from "./checklist";
import { tagOf } from "./orset";

function byCode(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * A text form of a checklist state that is the same for equal states, however
 * their maps and sets happened to be filled in. Everything is sorted, and each
 * piece sits in its own JSON slot, so text containing separators cannot be
 * mistaken for structure.
 *
 * Two states have the same canonical form exactly when they hold the same adds,
 * the same removal markers and the same registers (values and stamps).
 */
export function canonicalForm(state: ChecklistState): string {
  const adds = [...state.items.adds].sort(([a], [b]) => byCode(a, b));
  const removed = [...state.items.removed].sort(byCode);
  const fields = [...state.fields]
    .sort(([a], [b]) => byCode(a, b))
    .map(([id, item]) => [
      id,
      item.text.value,
      tagOf(item.text.stamp),
      item.done.value,
      tagOf(item.done.stamp),
    ]);
  return JSON.stringify({ adds, removed, fields });
}
