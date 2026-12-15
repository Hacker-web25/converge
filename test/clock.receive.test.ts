import { describe, expect, it } from "vitest";
import { HybridClock } from "../src/clock";
import { compareHlc, type Hlc } from "../src/hlc";

const remote = (wall: number, counter: number): Hlc => ({ wall, counter, node: "remote" });

describe("HybridClock.receive", () => {
  it("jumps to a remote stamp that is ahead of local time", () => {
    const clock = new HybridClock("a", () => 1_000);
    expect(clock.receive(remote(5_000, 3))).toEqual({ wall: 5_000, counter: 4, node: "a" });
  });

  it("keeps the local wall time when the remote stamp is older", () => {
    const clock = new HybridClock("a", () => 5_000);
    clock.tick();
    expect(clock.receive(remote(1_000, 9))).toEqual({ wall: 5_000, counter: 1, node: "a" });
  });

  it("takes the larger counter plus one when both walls are equal", () => {
    const clock = new HybridClock("a", () => 3_000);
    clock.tick(); // wall 3000, counter 0
    clock.tick(); // wall 3000, counter 1
    expect(clock.receive(remote(3_000, 7))).toEqual({ wall: 3_000, counter: 8, node: "a" });
  });

  it("resets the counter when local physical time is ahead of everything", () => {
    const clock = new HybridClock("a", () => 9_000);
    expect(clock.receive(remote(2_000, 5))).toEqual({ wall: 9_000, counter: 0, node: "a" });
  });

  it("returns a stamp strictly greater than both inputs", () => {
    const walls = [0, 500, 1_000, 2_000];
    for (const localNow of walls) {
      for (const remoteWall of walls) {
        for (const remoteCounter of [0, 1, 4]) {
          const clock = new HybridClock("a", () => localNow);
          const before = clock.tick();
          const incoming = remote(remoteWall, remoteCounter);
          const after = clock.receive(incoming);
          expect(compareHlc(after, before)).toBeGreaterThan(0);
          expect(compareHlc(after, incoming)).toBeGreaterThan(0);
        }
      }
    }
  });

  it("makes the next local tick come after the received stamp", () => {
    const clock = new HybridClock("a", () => 100); // this device's clock is far behind
    clock.receive(remote(10_000, 2));
    const next = clock.tick();
    expect(compareHlc(next, remote(10_000, 2))).toBeGreaterThan(0);
  });
});
