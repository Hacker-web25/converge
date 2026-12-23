import { describe, expect, it } from "vitest";
import { WHOLE_STATE_UP_TO } from "../src/peer";

describe("the defaults of a peer", () => {
  it("send a list of up to 64 items whole, and compare a longer one by groups", () => {
    expect(WHOLE_STATE_UP_TO).toBe(64);
  });
});
