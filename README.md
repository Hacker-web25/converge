# converge

An offline-first shared checklist built on CRDTs. Two devices edit the same list with no connection, sync later, and nobody's edit is lost.

**Status:** the clock, the register, the item set and the checklist document (items with a text and a done flag, merged field by field) are done and tested. Sync over a simulated network, persistence and a UI are next (see the roadmap).

## The problem

Two people share a grocery list. Both go offline (a basement supermarket, a flight) and both edit it. When they reconnect, something has to decide whose edit survives.

The obvious answer is "last write wins": stamp every edit with the device's clock and keep the newest. That fails the moment a clock is wrong, and device clocks do drift, get set by hand, or sit in the wrong time zone.

```
laptop (correct clock) writes "milk"
phone  (10 min behind)  syncs, sees "milk", then edits it to "oat milk"
merge by wall-clock time -> "milk" wins, because the phone's stamp is 10 minutes older
```

The phone's edit was clearly the later one, and it is silently thrown away. `test/clock-skew.test.ts` reproduces exactly this, then shows the fix.

## What is here

- **Hybrid logical clock** (`src/hlc.ts`, `src/clock.ts`). A stamp is `(wall, counter, node)`.
  - `tick()` stamps a local event and is always greater than the previous stamp, even if the wall clock stalls or steps backwards.
  - `receive(remote)` folds in a stamp from another device, so anything written afterwards is ordered after everything this device has seen, even when its own wall clock is behind.
- **LWW register** (`src/lww.ts`). `writeRegister` stamps a value; `mergeRegister` keeps the higher stamp. Stamps are totally ordered (wall, then counter, then node id), so every replica picks the same winner.
- **Observed-remove set** (`src/orset.ts`). The set of checklist item ids. Every add gets a unique tag built from a clock stamp. `removeFromSet` tombstones only the tags this device has seen, and an item is present while at least one of its tags is live. `mergeOrSets` is a union of adds and a union of tombstones. If one device removes an item while another adds it at the same time, the add wins, because the remover never saw that tag. It does not depend on clocks being correct, only on tags being unique.
- **Checklist document** (`src/checklist.ts`). A checklist is the item set plus, for every item id, two registers: `text` and `done`.
  - `addItem` makes an id from a clock stamp, so two devices can never create the same id. Adding "milk" on two devices makes two items, because identity comes from the id and not from the text.
  - `setText` and `setDone` each write only their own register. Changing the text on one device and ticking the item on another both survive a merge.
  - `removeItem` and `restoreItem` use the item set. A removed item keeps its registers, so restoring it brings back its latest text and tick. A restore adds a fresh tag, so it wins over removals it has seen.
  - `listItems` shows present items oldest first. The order comes from the stamp inside each id, and a device that has seen an item stamps its own items after it, so a device with a slow clock does not jump to the top of the list.
  - `mergeChecklists` merges the item sets and, for each item both sides know, each register separately. `syncChecklist` first moves the receiving device's clock past the newest stamp it received (`latestStamp`) and then merges, so a later edit beats an earlier one even when the editing device's clock is behind.

## How it is tested

- Unit tests for stamp ordering, `tick` and `receive`.
- Merge laws: `mergeRegister` is commutative, associative and idempotent, checked exhaustively over a set of 8 distinct writes. These are the properties that make order-independent syncing safe.
- Simulation: three replicas with clocks skewed by up to 5 seconds run 60 random writes and syncs, over 200 seeds. After syncing, every replica must hold the same value, and it must be the write with the highest stamp. The random generator is seeded, so a failure prints its seed and can be replayed.
- The clock-skew scenario above, with the naive version and the fixed version side by side.
- OR-Set: the three merge laws over 300 random cases each, the add-wins and removal-propagation scenarios, and a simulation of three replicas with skewed clocks running 80 random adds, removes and syncs over 200 seeds.
- OR-Set against a model: a separate check works out the expected items from a log of every add and every tag a removal covered, without calling the merge code, and compares that with the synced replicas. A wrong merge cannot hide behind its own logic.
- `test/orset.resurrection.test.ts` shows why simpler designs fail. A plain set with union merge brings deleted items back, and a set of deleted names can never add an item again.
- Checklist merge laws: commutative, associative and idempotent over 200 random cases each, using states sampled from random three-device histories (so they overlap, diverge and are often stale), plus a check that every added item keeps its registers through a merge.
- Checklist simulation: three replicas with skewed clocks run 100 random adds, text edits, ticks, removals, restores and syncs over 200 seeds. After syncing, every replica must hold the same state and the same ordered list, and the final list must also be the same when the syncs run in a different order.
- Checklist against a model: the expected final list is computed from a log of every add, every covered tag and every field write, with its own stamp comparison and without calling the merge code. An item must be present exactly when one of its adds was never covered, and each field must hold the newest write ever made to it, removed items included.
- `test/checklist.whole-item.test.ts` shows why there is one register per field. With one register per item, two edits to different fields clash and one is lost, every time. With one register per field, neither is.
- `test/checklist.sync.test.ts` reproduces the slow-clock problem for the checklist and shows that `syncChecklist` fixes it while a bare merge does not.

## Run it

```sh
npm install
npm test
npm run typecheck
```

## Limits and design notes

- Last-write-wins means that when two devices edit the same field at the same time, one edit is kept and the other is dropped. The choice is deterministic, but nothing is merged. Because each field has its own register, changing an item's text on one device and ticking it on another do not clash, but two edits to the same text do.
- Removal beats a concurrent edit. If one device removes an item while another edits it, the item is gone after the merge. The edit is not lost, though: it stays in the item's registers and shows up if the item is restored.
- Items are listed in creation order. Two items created offline on different devices are ordered by their stamps (time, then counter, then device name), and there is no manual reordering yet.
- The registers of removed items are never deleted, in the same way that tombstones are not.
- A device whose clock is far in the future can push everyone's stamps forward. This is a known trade-off of hybrid clocks. Rejecting stamps that are too far ahead is planned.
- Sync is currently state-based: replicas exchange whole states. Sending only changes comes later.
- Removals are kept as tombstones forever, so a set that is edited a lot keeps growing. Safe cleanup needs to know that every device has seen a removal, and that is not built yet.

## Roadmap

- [x] Observed-remove set, so items can be added and removed without deleted items coming back
- [x] Checklist document with one register per field
- [ ] Sync over a simulated network with drops, reordering and partitions
- [ ] Persistence
- [ ] A small web UI
