# converge

An offline-first shared checklist built on CRDTs. Two devices edit the same list with no connection, sync later, and nobody's edit is lost.

**Status:** the clock and the register are done and tested. Checklist items, sync and a UI are next (see the roadmap).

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

## How it is tested

- Unit tests for stamp ordering, `tick` and `receive`.
- Merge laws: `mergeRegister` is commutative, associative and idempotent, checked exhaustively over a set of 8 distinct writes. These are the properties that make order-independent syncing safe.
- Simulation: three replicas with clocks skewed by up to 5 seconds run 60 random writes and syncs, over 200 seeds. After syncing, every replica must hold the same value, and it must be the write with the highest stamp. The random generator is seeded, so a failure prints its seed and can be replayed.
- The clock-skew scenario above, with the naive version and the fixed version side by side.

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

## Roadmap

- [ ] Observed-remove set, so items can be added and removed without deleted items coming back
- [ ] Checklist document with one register per field
- [ ] Sync over a simulated network with drops, reordering and partitions
- [ ] Persistence
- [ ] A small web UI
