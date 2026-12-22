import { compareItemIds, type ChecklistState } from "../checklist";
import { hasElement } from "../orset";

/** One item as a page draws it. */
export interface ItemView {
  readonly id: string;
  readonly text: string;
  readonly done: boolean;
}

/** Items a device has the text of but no longer lists, as `restore` can bring them back, oldest first. */
export function removedItems(state: ChecklistState): ItemView[] {
  const gone: ItemView[] = [];
  for (const [id, fields] of state.fields) {
    if (!hasElement(state.items, id)) gone.push({ id, text: fields.text.value, done: fields.done.value });
  }
  return gone.sort((a, b) => compareItemIds(a.id, b.id));
}
