import { describe, expect, it } from "vitest";
import type { SyncMessage } from "../src/index";
import { listOf } from "./helpers/lists";
import { linkedPeers } from "./helpers/peers";

type Summary = Extract<SyncMessage, { kind: "summary" }>;

describe("the summary a peer sends", () => {
  it("carries the digest of the peer's whole list, as a greeting does", () => {
    const { get, pump, log } = linkedPeers(["phone", "laptop"], { wholeStateUpTo: 10 });
    get("laptop").state = listOf(200, "laptop").state;
    get("phone").hello("laptop");
    pump();
    const summaries = log.filter((mail) => mail.message.kind === "summary");
    expect(summaries).toHaveLength(1);
    expect(summaries[0]?.from).toBe("laptop");
    expect((summaries[0]?.message as Summary).digest).toBe(get("laptop").digest());
  });
});
