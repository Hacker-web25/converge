import type { ChecklistState } from "../../src/checklist";
import { listItems } from "../../src/checklist";
import { Device } from "../../src/web/device";
import { MemoryHub, type HubOptions } from "../../src/web/link";
import { newLog, recordChange } from "./checklist-sim";
import { FakeStorage } from "./fake-storage";
import { mulberry32, pick, randomInt } from "./prng";

const WORDS = ["milk", "eggs", "bread", "rice", "tea", "salt"];
const NAMES = ["a", "b", "c"];

export interface DeviceSimOptions extends Pick<HubOptions, "loss" | "duplicate" | "reorder"> {
  /** How many edits, greetings and restarts to make before settling. Default 60. */
  readonly actions?: number;
  /** How many chances to settle (each: every device greets, then everything waiting is delivered). Default 60. */
  readonly rounds?: number;
  /** Chance that an action is a restart of the device: closed, then opened again from what it saved. Default 0.06. */
  readonly restart?: number;
}

/** True when every device holds the same checklist. */
export function agree(devices: readonly Device[]): boolean {
  const first = devices[0]?.digest();
  return devices.every((device) => device.digest() === first);
}

/**
 * Run one random history on three devices that talk over a hub that loses, repeats and
 * reorders texts: edits, greetings, restarts, and a few texts delivered after each. The
 * devices' clocks are skewed by up to 5 seconds either way. Then keep greeting, over the same
 * faulty hub, until the devices agree, up to `rounds` times.
 *
 * `log` is what was done, kept apart from the devices so a test can work out the right answer
 * without the merge code it is checking. `divergedBefore` says whether the devices disagreed
 * when the history ended, before any settling. `settledIn` is how many rounds of greetings it
 * took after that, or undefined if the devices never agreed.
 */
export function simulateDevices(seed: number, options: DeviceSimOptions = {}) {
  const random = mulberry32(seed);
  const hub = new MemoryHub({
    loss: options.loss ?? 0.3,
    duplicate: options.duplicate ?? 0.2,
    reorder: options.reorder ?? true,
    random,
  });
  const log = newLog();
  const actions = options.actions ?? 60;
  const rounds = options.rounds ?? 60;
  const restartChance = options.restart ?? 0.06;

  let physicalNow = 1_000_000;
  const storages = NAMES.map(() => new FakeStorage());
  const skews = NAMES.map(() => randomInt(random, 10_001) - 5_000);
  const open = (i: number) =>
    new Device({
      id: NAMES[i]!,
      storage: storages[i]!,
      link: hub.link(),
      now: () => physicalNow + skews[i]!,
    });
  const devices = NAMES.map((_, i) => open(i));
  let restarts = 0;

  const edit = (device: Device, change: () => void) => {
    const before: ChecklistState = device.state;
    change();
    recordChange(log, before, device.state);
  };

  for (let step = 0; step < actions; step++) {
    physicalNow += randomInt(random, 21);
    const which = randomInt(random, devices.length);
    const device = devices[which]!;
    const roll = random();
    const visible = listItems(device.state).map((item) => item.id);
    const hidden = [...device.state.fields.keys()].filter((id) => !visible.includes(id));
    const label = `${pick(random, WORDS)} #${step}`;

    if (roll < 0.28) {
      edit(device, () => device.add(label));
    } else if (roll < 0.42) {
      if (visible.length > 0) edit(device, () => device.setText(pick(random, visible), label));
      else edit(device, () => device.add(label));
    } else if (roll < 0.56) {
      if (visible.length > 0) edit(device, () => device.setDone(pick(random, visible), random() < 0.5));
      else edit(device, () => device.add(label));
    } else if (roll < 0.66) {
      if (visible.length > 0) edit(device, () => device.remove(pick(random, visible)));
      else edit(device, () => device.add(label));
    } else if (roll < 0.72) {
      if (hidden.length > 0) edit(device, () => device.restore(pick(random, hidden)));
      else edit(device, () => device.add(label));
    } else if (roll < 0.72 + restartChance) {
      device.close();
      devices[which] = open(which);
      restarts++;
    } else {
      device.greet();
    }
    for (let n = randomInt(random, 4); n > 0; n--) hub.step();
  }

  const divergedBefore = !agree(devices);
  let settledIn: number | undefined;
  hub.flush();
  for (let round = 1; round <= rounds; round++) {
    for (const device of devices) device.greet();
    hub.flush();
    if (agree(devices)) {
      settledIn = round;
      break;
    }
  }

  return { hub, devices, storages, log, settledIn, divergedBefore, restarts, reopen: open };
}
