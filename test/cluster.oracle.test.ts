import { describe, expect, it } from "vitest";
import { expectedItems, newestValue } from "./helpers/checklist-model";
import { simulateCluster } from "./helpers/cluster-sim";

const SEEDS = 200;
const SLOW_TEST_MS = 60_000;

describe("cluster against an independent model", () => {
  it(
    `every device's list matches the model built from the edit log, for ${SEEDS} seeds`,
    () => {
      for (let seed = 0; seed < SEEDS; seed++) {
        const { cluster, log, tookMs } = simulateCluster(seed);
        expect(tookMs, `seed ${seed}: did not converge`).toBeDefined();
        const expected = expectedItems(log);
        for (const peer of cluster.peers) {
          const actual = peer
            .items()
            .map((item) => ({ id: item.id, text: item.text, done: item.done }))
            .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
          expect(actual, `seed ${seed}: ${peer.id}`).toEqual(expected);
        }
      }
    },
    SLOW_TEST_MS,
  );

  it(
    `removed items keep the newest value of every field on every device, for ${SEEDS} seeds`,
    () => {
      for (let seed = 0; seed < SEEDS; seed++) {
        const { cluster, log } = simulateCluster(seed);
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
      }
    },
    SLOW_TEST_MS,
  );

  it(
    `no edit is lost: every item ever added is known to every device, for ${SEEDS} seeds`,
    () => {
      for (let seed = 0; seed < SEEDS; seed++) {
        const { cluster, log } = simulateCluster(seed);
        const everAdded = new Set(log.adds.values());
        for (const peer of cluster.peers) {
          expect(new Set(peer.state.fields.keys()), `seed ${seed}: ${peer.id}`).toEqual(everAdded);
        }
      }
    },
    SLOW_TEST_MS,
  );
});
