# converge

An offline-first shared checklist built on CRDTs. Two devices edit the same list with no connection, sync later, and nobody's edit is lost.

**Status:** the clock, the register and the item set (add and remove) are done and tested. The checklist document, sync and a UI are next (see the roadmap).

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

## How it is tested

- Unit tests for stamp ordering, `tick` and `receive`.
- Merge laws: `mergeRegister` is commutative, associative and idempotent, checked exhaustively over a set of 8 distinct writes. These are the properties that make order-independent syncing safe.
- Simulation: three replicas with clocks skewed by up to 5 seconds run 60 random writes and syncs, over 200 seeds. After syncing, every replica must hold the same value, and it must be the write with the highest stamp. The random generator is seeded, so a failure prints its seed and can be replayed.
- The clock-skew scenario above, with the naive version and the fixed version side by side.
- OR-Set: the three merge laws over 300 random cases each, the add-wins and removal-propagation scenarios, and a simulation of three replicas with skewed clocks running 80 random adds, removes and syncs over 200 seeds.
- OR-Set against a model: a separate check works out the expected items from a log of every add and every tag a removal covered, without calling the merge code, and compares that with the synced replicas. A wrong merge cannot hide behind its own logic.
- `test/orset.resurrection.test.ts` shows why simpler designs fail. A plain set with union merge brings deleted items back, and a set of deleted names can never add an item again.

## Run it

```sh
npm install
npm test
npm run typecheck
```

## Limits and design notes

- Last-write-wins means that when two devices edit the same field at the same time, one edit is kept and the other is dropped. The choice is deterministic, but nothing is merged. Checklist items will use one register per field, so changing an item's text on one device and ticking it on another do not clash.
- A device whose clock is far in the future can push everyone's stamps forward. This is a known trade-off of hybrid clocks. Rejecting stamps that are too far ahead is planned.
- Sync is currently state-based: replicas exchange whole states. Sending only changes comes later.
- Removals are kept as tombstones forever, so a set that is edited a lot keeps growing. Safe cleanup needs to know that every device has seen a removal, and that is not built yet.

## Roadmap

- [x] Observed-remove set, so items can be added and removed without deleted items coming back
- [ ] Checklist document with one register per field
- [ ] Sync over a simulated network with drops, reordering and partitions
- [ ] Persistence
- [ ] A small web UI
