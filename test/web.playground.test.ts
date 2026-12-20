import { describe, expect, it } from "vitest";
import { DEVICES } from "../src/web/playground";
import { playground, texts } from "./helpers/playground";

describe("Playground", () => {
  it("starts with a phone and a laptop, both empty", () => {
    const { app } = playground();
    expect(DEVICES).toEqual(["phone", "laptop"]);
    expect(app.view().devices.map((d) => d.name)).toEqual(["phone", "laptop"]);
    expect(app.view().devices.every((d) => d.items.length === 0)).toBe(true);
  });

  it("shows an added item on the device it was added on at once", () => {
    const { app } = playground();
    const id = app.add("phone", "milk");
    expect(id).toBeDefined();
    expect(app.view().devices[0]!.items).toEqual([{ id, text: "milk", done: false }]);
    expect(texts(app, "laptop")).toEqual([]);
  });

  it("shows it on the other device once time has passed", () => {
    const { app } = playground();
    app.add("phone", "milk");
    app.advance(5_000);
    expect(texts(app, "laptop")).toEqual(["milk"]);
  });

  it("does not show it on the other device before the network could have carried it", () => {
    const { app } = playground(2, { network: { minDelay: 400, maxDelay: 400 } });
    app.add("phone", "milk");
    app.advance(100);
    expect(texts(app, "laptop")).toEqual([]);
  });

  it("trims the text, and ignores text that is empty or only spaces", () => {
    const { app } = playground();
    expect(app.add("phone", "   ")).toBeUndefined();
    expect(app.add("phone", "")).toBeUndefined();
    app.add("phone", "  eggs  ");
    expect(texts(app, "phone")).toEqual(["eggs"]);
  });

  it("lists items oldest first, whichever device they were added on", () => {
    const { app } = playground();
    app.add("phone", "one");
    app.advance(3_000);
    app.add("laptop", "two");
    app.advance(3_000);
    app.add("phone", "three");
    app.advance(3_000);
    expect(texts(app, "phone")).toEqual(["one", "two", "three"]);
    expect(texts(app, "laptop")).toEqual(["one", "two", "three"]);
  });

  it("keeps what each device saved in the storage it was given, under the namespace", () => {
    const { app, storage } = playground(3, { namespace: "lists" });
    app.add("phone", "milk");
    expect([...storage.items.keys()].sort()).toEqual(["lists:phone:0", "lists:phone:1"]);
  });

  it("treats a negative or fractional amount of time sensibly", () => {
    const { app } = playground();
    expect(() => app.advance(-5)).not.toThrow();
    expect(() => app.advance(12.7)).not.toThrow();
  });
});
