import type { Cluster } from "../../src/index";
import { decodeMessage, encodeMessage } from "../../src/web/wire";

/** What went through the wire, counted by `throughWire`. */
export interface WireStats {
  /** Messages the devices tried to send. */
  sent: number;
  /** Messages the wire format refused to read back, such as one that was too long. They are not delivered. */
  refused: number;
  /** Characters of every message sent, as text. */
  characters: number;
  /** Characters of the longest message sent. */
  largest: number;
}

/**
 * Send every message of a cluster as the text a real channel would carry: written out,
 * read back with the same checks a page makes, and delivered only if it passes. A message
 * that is refused is lost, as on a channel that drops what it cannot take.
 */
export function throughWire(cluster: Cluster): WireStats {
  const stats: WireStats = { sent: 0, refused: 0, characters: 0, largest: 0 };
  const deliver = cluster.network.send.bind(cluster.network);
  cluster.network.send = (from, to, message) => {
    const text = encodeMessage({ from, to, message });
    stats.sent++;
    stats.characters += text.length;
    stats.largest = Math.max(stats.largest, text.length);
    const read = decodeMessage(text);
    if (!read.ok) {
      stats.refused++;
      return;
    }
    deliver(from, to, read.envelope.message);
  };
  return stats;
}
