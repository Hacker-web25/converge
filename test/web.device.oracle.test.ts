import { describe, expect, it } from "vitest";
import { expectedItems, newestValue } from "./helpers/checklist-model";
import { simulateDevices } from "./helpers/device-sim";

const SEEDS = 150;
const SLOW_TEST_MS = 60_000;

describe("devices on a faulty channel, against an independent model", () => {
  it(
    `settle on one checklist, for ${SEEDS} seeds`,
    () => {
      for (let seed = 0; seed < SEEDS; seed++) {
        const { settledIn } = simulateDevices(seed);
        expect(settledIn, `seed ${seed}: did not settle`).toBeDefined();
      }
    },
    SLOW_TEST_MS,
  );

  it(
    `every device's list matches the model built from the edit log, for ${SEEDS} seeds`,
    () => {
      for (let seed = 0; seed < SEEDS; seed++) {
        const { devices, log } = simulateDevices(seed);
        const expected = expectedItems(log);
        for (const device of devices) {
          const actual = device
            .items()
            .map((item) => ({ id: item.id, text: item.text, done: item.done }))
            .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
          expect(actual, `seed ${seed}: ${device.id}`).toEqual(expected);
        }
      }
    },
    SLOW_TEST_MS,
  );

  it(
    `removed items keep the newest value of every field, and no item is forgotten, for ${SEEDS} seeds`,
    () => {
      for (let seed = 0; seed < SEEDS; seed++) {
        const { devices, log } = simulateDevices(seed);
        const everAdded = new Set(log.adds.values());
        for (const device of devices) {
          expect(new Set(device.state.fields.keys()), `seed ${seed}: ${device.id}`).toEqual(everAdded);
          for (const [id, fields] of device.state.fields) {
            expect(fields.text.value, `seed ${seed}: text of ${id} on ${device.id}`).toBe(newestValue(log.texts.get(id)));
            expect(fields.done.value, `seed ${seed}: done of ${id} on ${device.id}`).toBe(newestValue(log.dones.get(id)));
          }
        }
      }
    },
    SLOW_TEST_MS,
  );

  it(
    `what each device saved is what it shows, for ${SEEDS} seeds`,
    () => {
      for (let seed = 0; seed < SEEDS; seed++) {
        const { devices, reopen } = simulateDevices(seed);
        devices.forEach((device, i) => {
          const digest = device.digest();
          device.close();
          expect(reopen(i).digest(), `seed ${seed}: ${device.id}`).toBe(digest);
        });
      }
    },
    SLOW_TEST_MS,
  );

  it("is not an easy test: texts are lost and repeated, and devices restart, and the devices end the history apart", () => {
    let lost = 0;
    let duplicated = 0;
    let restarts = 0;
    let apart = 0;
    for (let seed = 0; seed < 40; seed++) {
      const run = simulateDevices(seed);
      lost += run.hub.stats.lost;
      duplicated += run.hub.stats.duplicated;
      restarts += run.restarts;
      if (run.divergedBefore) apart++;
    }
    expect(lost).toBeGreaterThan(100);
    expect(duplicated).toBeGreaterThan(50);
    expect(restarts).toBeGreaterThan(20);
    expect(apart).toBeGreaterThan(20); // the devices really were apart when the history ended
  });

  it("settles from a bad start: most of everything lost, and every text arriving out of order", () => {
    for (let seed = 0; seed < 30; seed++) {
      const { settledIn } = simulateDevices(seed, { loss: 0.6, duplicate: 0.5, reorder: true, actions: 80, rounds: 200 });
      expect(settledIn, `seed ${seed}`).toBeDefined();
    }
  });
});
