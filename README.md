# converge

An offline-first shared checklist built on CRDTs. Two devices edit the same list with no connection, sync later, and nobody's edit is lost.

**Status:** the clock, the register, the item set, the checklist document, sync between devices over a simulated faulty network (loss, duplicates, reordering, partitions) and saving to storage that can crash mid-write are done and tested. A small web UI is next (see the roadmap).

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
- **Simulated network** (`src/network.ts`). `SimNetwork` runs on a virtual clock and a seeded random generator, so a run can be replayed exactly. It can delay each message by a random amount (so a later message can overtake an earlier one), drop messages, deliver some twice, and split nodes into partitions that cannot reach each other until healed. A message is checked against the partition both when it is sent and when it is due, so messages already on their way when a partition starts are lost too. It keeps counts of everything it did.
- **Digest** (`src/digest.ts`). `canonicalForm` writes a checklist state as text that is identical for equal states, however their maps were filled in, and `digestOf` turns that into a 14-digit fingerprint. Two devices compare fingerprints to find out whether they already agree.
- **Peer and protocol** (`src/peer.ts`). A `Peer` is one device: a checklist, a clock and the local edits. Syncing uses two messages. A `hello` carries only a digest. A device that gets a `hello` with a different digest answers with its whole state and asks for the sender's in return. A device that receives a state merges it with `syncChecklist`, and answers with the merged result only if that holds something the sender lacked. Because a merge is safe to repeat and to do in any order, the protocol needs no acknowledgements, sequence numbers or retries: a lost message is made up for by the next greeting, a duplicate changes nothing, and a late message can never roll anything back.
- **Cluster** (`src/cluster.ts`). A few peers on one `SimNetwork`, with each device's wall clock offset by an optional skew. On each round every peer greets a random other peer. `runUntilConverged` runs until all devices hold the same checklist. The cluster counts messages by kind, which shows that once devices agree they exchange only the tiny greetings and no whole states.
- **Codec** (`src/codec.ts`). `encodeChecklist` writes a checklist as JSON with a `format` name and a `version`, in an order that depends only on the content, so equal checklists give equal text. `decodeChecklist` is strict and never throws. It returns the checklist, or the first thing wrong and where (`$.fields[2][1].text.stamp.wall`). It checks the exact set of keys, every type, that numbers are whole and safe, that every tag is in the canonical spelling, that nothing is listed twice, that every removal covers a tag that was added, and that every added item has its registers. The text also carries a `digest` of the checklist, checked last. That catches damage that still parses, such as one letter of an item's text flipped. A document that fails any check is refused whole, never partly used.
- **Stores and saving** (`src/store.ts`, `src/persist.ts`). A `Store` is anything that keeps one piece of text: `read()` and `write(text)`. A device keeps its checklist in several copies. `saveChecklist` writes them one at a time, and `loadChecklist` reads every copy, merges the ones that decode, and reports for each copy `ok`, `missing` or `damaged`. Copies written by one device are older and newer versions of one checklist, so merging them gives the newest. Loading never writes. The result is `fresh` (nothing was ever saved), `ok`, `recovered` (a copy was damaged but another was good) or `unreadable` (something is stored and none of it can be read; the caller must not save over it).
- **Which copy to write first** (`saveChecklist`). Writing the same copy first every time is not enough. A crash can leave one copy damaged, or old, while the other is good. If the next save began with the good copy and crashed too, nothing would be left that is both readable and up to date. So each save first looks at what the copies hold, works out the newest state, and writes the copies that are damaged, missing or behind before the ones that are up to date. A copy is only overwritten while another copy still holds everything the device has.
- **File store** (`src/file-store.ts`, Node only, not exported from the index, and a test checks that nothing else touches Node modules). `FileStore` writes `<path>.tmp`, flushes it to disk, renames it over the real file and flushes the directory, so a crash leaves the old file or the new one. A leftover `.tmp` is ignored.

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
- Network: each fault on its own (delay range, drops, duplicates, partitions), then over 100 random runs with every fault on at once. Each run repeats exactly for the same seed, the counts balance at every step (sent plus duplicated equals delivered, dropped, blocked and in flight), nothing arrives before it could, and nothing crosses a partition.
- Digest: equal states give the same fingerprint however they were built, and over 6,000 random states no two different ones share a fingerprint.
- Peer and cluster scenarios: convergence through 60% loss, every message delivered twice, delays from 1 to 500 ms, and all three together. The final state is exactly the state a clean network ends in, so faults change how long syncing takes and not the result. Further scenarios: both sides keeping their edits across a partition, a removal beating a concurrent edit, a device cut off for a long time, a link that keeps flapping, and devices whose clocks are minutes apart.
- Cluster simulation: four devices with a randomly bad network (loss, duplicates, delay) and clocks off by up to a minute run a random schedule of edits, partitions and heals, over 200 seeds. After the network heals, every device must hold the same checklist and keep holding it. A separate check builds the expected list from a log of every edit, using none of the sync or merge code, and compares it with every device's list. Another confirms no device ever lacks an item that was added.
- Traffic: a cluster whose devices agree sends no whole states however long it runs, including over the random bad networks above.
- `test/cluster.naive.test.ts` shows why the design is needed. A simpler scheme that forwards each edit as "set this field to this value" and applies it on arrival, with no stamps, no merge and no re-sync, ends with devices agreeing on 1 of 100 runs over the bad network and 2 of 100 with only reordering and duplicates. It breaks even on a perfect network if two devices write the same field at the same instant, because each applies the other's value last. The real system agreed on all 100 runs in both cases.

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
- Sync is state-based: when two devices differ they exchange whole checklists, not changes. The digest check means agreeing devices send nothing but fingerprints, but a checklist that is large and slightly different still travels in full. Sending only the difference is not built.
- A digest cannot say which device is ahead. If the device that says hello is the one with news, the other side still sends its (older) state first, so that exchange costs three messages instead of two.
- The digest is a 53-bit non-cryptographic hash. If two different checklists ever collided, the devices would wrongly think they agree until one of them changed. For a pair the chance is about 1 in 9 quadrillion. It is a shortcut for saving bandwidth, not a security measure, and nothing here authenticates devices or messages.
- The network is simulated. Messages are passed as objects in memory, so there is no wire format, real transport or retry timer yet, and the simulation does not model corrupted or forged messages. Partitions split devices into groups that cannot talk; it does not model one-way links.
- Devices greet random peers, so how fast a change spreads is a matter of probability. In the tests it always converged, but there is no hard time bound.
- Removals are kept as tombstones forever, so a set that is edited a lot keeps growing. Safe cleanup needs to know that every device has seen a removal, and that is not built yet.

## Roadmap

- [x] Observed-remove set, so items can be added and removed without deleted items coming back
- [x] Checklist document with one register per field
- [x] Sync over a simulated network with drops, reordering and partitions
- [ ] Persistence
- [ ] A small web UI
