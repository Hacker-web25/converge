# converge

An offline-first shared checklist built on CRDTs. Two devices edit the same list with no connection, sync later, and nobody's edit is lost.

**Status:** the clock, the register, the item set, the checklist document, sync between devices over a simulated faulty network (loss, duplicates, reordering, partitions), saving to storage that can crash mid-write, and a small web page that shows all of it with two devices side by side are done and tested. Real sync between two browser tabs is next (see the roadmap).

![The page with the laptop offline: both devices have edited the list and the thread between them is broken](docs/screenshot.png)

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
- **Restarting a device** (`src/peer.ts`). A `Peer` can start from a saved checklist (`state`) and be given an `onChange` hook. The hook is called with every new checklist just before it takes effect, for local edits and for received states that change something, and if it throws the change is not applied. A device only ever sends its current checklist, so nothing is sent before it was saved. Starting from a saved checklist also moves the clock past every stamp in it. A restarted device may have a clock that is minutes behind, and without this its first new item could get the same id as one it made before the restart, which makes merging depend on the order of the merges and leaves devices disagreeing.
- **Cluster** (`src/cluster.ts`). A few peers on one `SimNetwork`, with each device's wall clock offset by an optional skew. On each round every peer greets a random other peer. `runUntilConverged` runs until all devices hold the same checklist. The cluster counts messages by kind, which shows that once devices agree they exchange only the tiny greetings and no whole states. With `storage` given, each device saves to its own copies and `restart(id, wallOffset)` replaces it with a new device that starts from what it saved and has a clock set `wallOffset` ms off. Messages already on their way reach the new device.
- **Codec** (`src/codec.ts`). `encodeChecklist` writes a checklist as JSON with a `format` name and a `version`, in an order that depends only on the content, so equal checklists give equal text. `decodeChecklist` is strict and never throws. It returns the checklist, or the first thing wrong and where (`$.fields[2][1].text.stamp.wall`). It checks the exact set of keys, every type, that numbers are whole and safe, that every tag is in the canonical spelling, that nothing is listed twice, that every removal covers a tag that was added, and that every added item has its registers. The text also carries a `digest` of the checklist, checked last. That catches damage that still parses, such as one letter of an item's text flipped. A document that fails any check is refused whole, never partly used.
- **Stores and saving** (`src/store.ts`, `src/persist.ts`). A `Store` is anything that keeps one piece of text: `read()` and `write(text)`. A device keeps its checklist in several copies. `saveChecklist` writes them one at a time, and `loadChecklist` reads every copy, merges the ones that decode, and reports for each copy `ok`, `missing` or `damaged`. Copies written by one device are older and newer versions of one checklist, so merging them gives the newest. Loading never writes. The result is `fresh` (nothing was ever saved), `ok`, `recovered` (a copy was damaged but another was good) or `unreadable` (something is stored and none of it can be read; the caller must not save over it).
- **Which copy to write first** (`saveChecklist`). Writing the same copy first every time is not enough. A crash can leave one copy damaged, or old, while the other is good. If the next save began with the good copy and crashed too, nothing would be left that is both readable and up to date. So each save first looks at what the copies hold, works out the newest state, and writes the copies that are damaged, missing or behind before the ones that are up to date. A copy is only overwritten while another copy still holds everything the device has.
- **File store** (`src/file-store.ts`, Node only, not exported from the index, and a test checks that nothing else touches Node modules). `FileStore` writes `<path>.tmp`, flushes it to disk, renames it over the real file and flushes the directory, so a crash leaves the old file or the new one. A leftover `.tmp` is ignored.
- **Browser storage** (`src/web/storage-store.ts`, `src/web/keys.ts`). `StorageStore` turns anything shaped like `localStorage` (`getItem`, `setItem`, `removeItem`) into a `Store`, so the same save and load code runs in the browser. Each device keeps two copies under `converge:<device>:<copy>`. `MemoryStorage` is the stand-in used when the browser refuses storage, and in tests.
- **Playground** (`src/web/playground.ts`). A controller around a `Cluster` with two devices, `phone` and `laptop`, that touches no DOM, so it is tested with plain function calls. `view()` returns everything a page needs: each device's items, its removed items, whether it is online and its fingerprint, whether the two agree, an activity log (newest first, at most 50 entries) and the current error, if any. The actions are `add`, `setText`, `setDone`, `toggle`, `remove`, `restore`, `setOnline` (a partition between the two devices), `restart` (the new device's clock can be a minute, an hour or a day behind), `damageCopy`, `reset`, and `advance`, which moves the simulated time forward.
  - A change that cannot be saved is refused and nothing changes. That includes a change when storage is full, and text longer than 200 characters. The page shows what failed and on which device. The error clears after a successful change or a successful save on the device that failed.
  - `advance` moves time in steps of 10 ms and checks for agreement after each one, so the log says "phone and laptop agree again" with the time at which it happened. When a save fails during syncing, it tries again on the next step instead of giving up.
  - Restarting a device replaces it with a new one that starts from what it saved, and the log says what the load found: nothing saved, all fine, or a damaged copy recovered from the other.
- **Page** (`src/web/dom.ts`, `render.ts`, `app.ts`, `main.ts`). Plain TypeScript with no framework. `h()` builds elements and sets text only, never HTML, and refuses `on*` attributes. `render.ts` patches the page from a view and matches items by id, so an unchanged item's elements are left alone. A text box that has focus is not overwritten, so a change arriving from the other device does not eat what you are typing. `app.ts` handles events once at the root and runs a 100 ms timer that calls `advance` and re-renders. `main.ts` starts it on `window.localStorage` and falls back to `MemoryStorage` with a visible notice when storage is not available. `test/dom-free.test.ts` fails if any other file uses a DOM global, which keeps the controller testable without a browser.
- **Build** (`npm run build`). esbuild bundles `src/web/main.ts` into one minified script, `web/dist/app.js` (26.5 KB). It is an IIFE with no module loading, so `web/index.html` also works when opened from disk.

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
- Codec: a checklist survives writing and reading unchanged for every snapshot of 100 random histories, and a document with 2,000 items does too. Damage is refused: the text cut at every possible length, cut and filled with zeros or junk, over 15,000 single-character substitutions of one document (fewer than 1 in 100 is accepted, and each one accepted was checked to give back the same checklist), bit flips, swapped, dropped or doubled parts, random text, random JSON of every shape, and a real document with random parts replaced.
- Saving and crashes (`test/persist.crash.test.ts`): a save cut short at every point of the text, in two modes (the old text cleared first, or the new text written over the old), in each of two copies, for hand-built and random edits, makes more than 10,000 crash points. At every one, loading gives exactly the old checklist or exactly the new one, never a damaged one. A single copy is not safe: cut short, it loses more than 99% of the points when the file is cleared first and more than half when it is overwritten in place.
- Crashes that follow each other (`test/persist.crash.test.ts`): 300 random histories each save a growing checklist after every step, crashing in about half of the saves and restarting from what the device can read, with nothing repairing the damage in between. With the real save, 4,374 crashes lose nothing and always leave something to read. Writing the copies in the same order every time fails: in 229 of the 300 runs both copies ended up damaged. Writing damaged copies first fails differently: it always leaves something readable, but 45 times that was older than what the device held, in 41 of the 300 runs, because a copy can be readable and old.
- `test/peer.restore.test.ts` shows what the clock rule is for. A careless restart reuses an id with identical stamps, and merging then gives different answers depending on the order, so devices stay apart.
- Saved before sent (`test/peer.autosave.test.ts`): over 60 random histories with messy delivery, every state a device sends was passed to its save hook first. A hook that throws leaves the device as it was, and the same state is applied when it arrives again.
- Crash simulation (`test/cluster.crash.test.ts`): the four-device simulation again, over 200 seeds, with devices that crash at random and come back with clocks up to two minutes off in either direction. Altogether it makes about 3,600 restarts, 2,200 of them in the middle of a save, which cuts one copy short, in a local edit or in a received state, and 1,200 find a damaged copy and use the other. Every device must still end up with the list the model works out from the edit log, nothing is lost, and what a device saved always equals what it holds. A device finds nothing readable only when it crashed in its very first save, when it holds nothing.
- Breaking the code on purpose: the persistence code (codec, order, save and load, file store, peer restore and save hook, cluster restart) was changed in 66 small ways, such as skipping a check, swapping two lines or ignoring an option, and the tests had to fail for every one. 59 failed straight away. The other 7 were real gaps: sorting by locale instead of code unit, a pair with a third element, tags with a wall time or counter of exactly 2^53, flushing the file or the folder at the wrong time or not at all, and a restarted device whose clock offset was ignored. Each has its own test now.
- The crash simulation is what found a flaw in the first version of `saveChecklist`. Two crashes with no repair between them could leave both copies unusable, and a copy that was readable but behind did not protect an edit the device had already adopted. Both cases are now the two simpler save orders in the crash test above, which fail where the real one does not.

## Run it

```sh
npm install
npm test
npm run typecheck
```

To open the page:

```sh
npm run build   # writes web/dist/app.js
# then open web/index.html in a browser (it works from disk)
```

or `npm run dev`, which rebuilds on every change and serves the page at http://localhost:8080.

The two devices live in one page. Add items on either one, switch a device's "Online" switch off to cut it from the other, edit on both, and switch it back on to watch the thread between them reconnect. "Try a failure" restarts a device with its clock a minute, an hour or a day behind, or damages one of its two saved copies. Reloading the page keeps both lists, because each device saves to `localStorage`.

## Limits and design notes

- Last-write-wins means that when two devices edit the same field at the same time, one edit is kept and the other is dropped. The choice is deterministic, but nothing is merged. Because each field has its own register, changing an item's text on one device and ticking it on another do not clash, but two edits to the same text do.
- Removal beats a concurrent edit. If one device removes an item while another edits it, the item is gone after the merge. The edit is not lost, though: it stays in the item's registers and shows up if the item is restored.
- Items are listed in creation order. Two items created offline on different devices are ordered by their stamps (time, then counter, then device name), and there is no manual reordering yet.
- The registers of removed items are never deleted, in the same way that tombstones are not.
- A device whose clock is far in the future can push everyone's stamps forward. This is a known trade-off of hybrid clocks. Rejecting stamps that are too far ahead is planned.
- Sync is state-based: when two devices differ they exchange whole checklists, not changes. The digest check means agreeing devices send nothing but fingerprints, but a checklist that is large and slightly different still travels in full. Sending only the difference is not built.
- A digest cannot say which device is ahead. If the device that says hello is the one with news, the other side still sends its (older) state first, so that exchange costs three messages instead of two.
- The digest is a 53-bit non-cryptographic hash. If two different checklists ever collided, the devices would wrongly think they agree until one of them changed. For a pair the chance is about 1 in 9 quadrillion. It is a shortcut for saving bandwidth, not a security measure, and nothing here authenticates devices or messages.
- The network is simulated. Messages are passed as objects in memory, so there is no real transport or retry timer yet (the saved format is not used on the wire), and the simulation does not model corrupted or forged messages. Partitions split devices into groups that cannot talk; it does not model one-way links.
- Devices greet random peers, so how fast a change spreads is a matter of probability. In the tests it always converged, but there is no hard time bound.
- Every change saves the whole checklist, and every save first reads and decodes each copy to decide which to write first. Saves are synchronous, so a very large checklist would block while it is written.
- The format has a `version`, and only version 1 exists. The stored digest depends on the canonical text and on the hash, so changing either one needs a new version. There is no migration yet.
- With a single copy nothing protects a save. The very first save has no good copy to fall back on either, so a crash in it can leave nothing readable. There was nothing to lose yet, but `loadChecklist` reports `unreadable`, and a caller must not save over what it finds in that case.
- `FileStore` assumes one writer per path, and flushing the directory after the rename is best effort, since not every system allows it. A store that reports a write as done and then loses it is not handled.
- A device's id must stay the same across restarts. Two devices that share an id can issue the same stamps.
- Copies are plain JSON. Nothing is encrypted, and nothing proves that a copy came from this device. The digest finds accidental damage, not tampering.
- Removals are kept as tombstones forever, so a set that is edited a lot keeps growing. Safe cleanup needs to know that every device has seen a removal, and that is not built yet.

## Roadmap

- [x] Observed-remove set, so items can be added and removed without deleted items coming back
- [x] Checklist document with one register per field
- [x] Sync over a simulated network with drops, reordering and partitions
- [x] Persistence: a strict versioned format, several copies, and recovery after crashes mid-save
- [x] A small web UI: two devices side by side, with offline switches, restarts with a wrong clock and damaged copies
- [ ] Real sync between two browser tabs, so each tab is one device (a `BroadcastChannel` transport behind the same `Peer`)
