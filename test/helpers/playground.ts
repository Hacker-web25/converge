import { Playground, type DeviceName, type PlaygroundOptions } from "../../src/web/playground";
import { FakeStorage } from "./fake-storage";
import { mulberry32 } from "./prng";

/** A playground over a fake storage, with a seeded network and a fixed starting time. */
export function playground(seed = 1, extra: Partial<PlaygroundOptions> = {}) {
  const storage = new FakeStorage();
  const app = new Playground({ storage, random: mulberry32(seed), now: () => 1_700_000_000_000, ...extra });
  return { app, storage };
}

/** The text of every item a device shows, oldest first. */
export function texts(app: Playground, device: DeviceName): string[] {
  return app
    .view()
    .devices.find((d) => d.name === device)!
    .items.map((item) => item.text);
}
