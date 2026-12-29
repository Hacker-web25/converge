import type { ChecklistState } from "./checklist";
import type { Tag } from "./orset";

/**
 * Take the given adds out of a checklist, with the removals that cover them. Nothing else changes: the
 * item's registers stay, and so do its other adds. A tag that is not in the checklist is ignored.
 *
 * It returns `state` itself when none of the tags is there, so what is worked out from a checklist
 * (its bundles, its frontier) is kept for as long as the checklist is in use.
 *
 * This is a plain deletion, and what it deletes is a fact the other devices may still be relying on.
 * An add that is dropped while some device still holds it, and does not hold the removal, is brought
 * back to life by the next merge with that device. `clearTombstones` is the one to call for removals;
 * this is for a device that has a reason to refuse an add whatever its state.
 */
export function dropTags(state: ChecklistState, tags: ReadonlySet<Tag>): ChecklistState {
  let adds: Map<Tag, string> | undefined;
  let removed: Set<Tag> | undefined;
  for (const tag of tags) {
    if (state.items.adds.has(tag)) {
      adds ??= new Map(state.items.adds);
      adds.delete(tag);
    }
    if (state.items.removed.has(tag)) {
      removed ??= new Set(state.items.removed);
      removed.delete(tag);
    }
  }
  if (adds === undefined && removed === undefined) return state;
  return { items: { adds: adds ?? state.items.adds, removed: removed ?? state.items.removed }, fields: state.fields };
}

/**
 * Forget removals: for each tag that has been removed, drop the tag and the add it covers. The list a
 * person sees does not change, since a removed add shows nothing, and neither do the item's registers,
 * so a removed item can still be restored. What goes is the part of the checklist that only says
 * "this add is no more", which grows with every removal and never shrinks on its own.
 *
 * A tag that is still live, or that is not in the checklist, is left alone.
 *
 * Whether it is safe is a question about other devices and not about this checklist. A removal exists to
 * stop an add that another device holds. Drop it while that device still holds the add and has not seen
 * the removal, and the next merge with that device brings the item back to every device that has
 * forgotten the removal. See `Peer.clear` for what a device needs to know first.
 */
export function clearTombstones(state: ChecklistState, tags: Iterable<Tag>): ChecklistState {
  const covered = new Set<Tag>();
  for (const tag of tags) {
    if (state.items.removed.has(tag)) covered.add(tag);
  }
  return dropTags(state, covered);
}
