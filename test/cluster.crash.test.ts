import { beforeAll, describe, expect, it } from "vitest";
import { canonicalForm, digestOf, loadChecklist } from "../src/index";
import { expectedItems, newestValue } from "./helpers/checklist-model";
import { simulateCluster, type ClusterRun } from "./helpers/cluster-sim";

const SEEDS = 200;
const SLOW_TEST_MS = 120_000;

/** Every seed is simulated once, with crashes, and shared by the tests below. */
let cached: ClusterRun[] | undefined;
function runs(): ClusterRun[] {
  cached ??= Array.from({ length: SEEDS }, (_, seed) => simulateCluster(seed, 200, 300_000, { crashes: true }));
  return cached;
}

describe("devices that crash, restart with a wrong clock and lose half-written saves", () => {
  // The simulations take a while, so they are done here once, under a long
  // timeout, and every test below can then be run on its own and stay quick.
  beforeAll(() => {
    runs();
  }, SLOW_TEST_MS);

  it(
    `every device still ends up with the list the model says, for ${SEEDS} seeds`,
    () => {
      runs().forEach(({ cluster, log, tookMs }, seed) => {
        expect(tookMs, `seed ${seed}: did not converge`).toBeDefined();
        const expected = expectedItems(log);
        for (const peer of cluster.peers) {
          const actual = peer
            .items()
            .map((item) => ({ id: item.id, text: item.text, done: item.done }))
            .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
          expect(actual, `seed ${seed}: ${peer.id}`).toEqual(expected);
        }
      });
    },
    SLOW_TEST_MS,
  );

  it(
    "removed items keep the newest value of every field on every device",
    () => {
      runs().forEach(({ cluster, log }, seed) => {
        for (const peer of cluster.peers) {
          for (const [id, fields] of peer.state.fields) {
            expect(fields.text.value, `seed ${seed}: text of ${id} on ${peer.id}`).toBe(
              newestValue(log.texts.get(id)),
            );
            expect(fields.done.value, `seed ${seed}: done of ${id} on ${peer.id}`).toBe(
              newestValue(log.dones.get(id)),
            );
          }
        }
      });
    },
    SLOW_TEST_MS,
  );

  it(
    "no edit is lost: every item ever added is known to every device",
    () => {
      runs().forEach(({ cluster, log }, seed) => {
        const everAdded = new Set(log.adds.values());
        for (const peer of cluster.peers) {
          expect(new Set(peer.state.fields.keys()), `seed ${seed}: ${peer.id}`).toEqual(everAdded);
        }
      });
    },
    SLOW_TEST_MS,
  );

  it(
    "what a device saved is what it holds, and what it holds can always be read back",
    () => {
      runs().forEach(({ cluster, copies }, seed) => {
        for (const peer of cluster.peers) {
          const saved = loadChecklist(copies!.get(peer.id)!);
          expect(["ok", "recovered"], `seed ${seed}: ${peer.id} was ${saved.outcome}`).toContain(saved.outcome);
          expect(canonicalForm(saved.state), `seed ${seed}: ${peer.id}`).toBe(canonicalForm(peer.state));
        }
      });
    },
    SLOW_TEST_MS,
  );

  it("really did crash devices, cut saves short, and bring devices back from a damaged copy", () => {
    const all = runs();
    const sum = (pick: (run: ClusterRun) => number) => all.reduce((total, run) => total + pick(run), 0);
    expect(sum((run) => run.restarts)).toBeGreaterThan(2_000);
    expect(sum((run) => run.tornSaves)).toBeGreaterThan(1_000);
    expect(sum((run) => run.recoveredRestarts)).toBeGreaterThan(200);
  });

  it("only ever finds nothing readable on a device that had nothing yet", () => {
    // The very first save has no good copy to fall back on, so a crash in it can
    // leave nothing readable. The device was empty then, so nothing is lost.
    const all = runs();
    expect(all.reduce((total, run) => total + run.unreadableRestarts, 0)).toBeGreaterThan(0);
    for (const [seed, run] of all.entries()) {
      expect(run.unreadableWithData, `seed ${seed}`).toBe(0);
    }
  });

  it("is repeatable: a seed gives the same history twice", () => {
    for (const seed of [0, 1, 2, 3, 4]) {
      const first = simulateCluster(seed, 200, 300_000, { crashes: true });
      const second = simulateCluster(seed, 200, 300_000, { crashes: true });
      expect(digestOf(second.cluster.peer("a").state)).toBe(digestOf(first.cluster.peer("a").state));
      expect(second.restarts).toBe(first.restarts);
      expect(second.tornSaves).toBe(first.tornSaves);
    }
  });
});

describe("a simulation without crashes", () => {
  it("restarts nobody and keeps no copies, exactly as before", () => {
    for (const seed of [0, 1, 2]) {
      const run = simulateCluster(seed);
      expect(run.restarts).toBe(0);
      expect(run.tornSaves).toBe(0);
      expect(run.copies).toBeUndefined();
      expect(run.options.storage).toBeUndefined();
    }
  });
});
