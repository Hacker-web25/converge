import { HybridClock, Peer, type PeerOptions, type SyncMessage } from "../../src/index";
import { encodeMessage } from "../../src/web/wire";

export interface Mail {
  readonly from: string;
  readonly to: string;
  readonly message: SyncMessage;
}

/**
 * Peers joined by a perfect, instant link, that keep a log of every message and how
 * many characters it takes as text on the wire. `pump` delivers everything queued,
 * replies included, until nothing is left to deliver.
 */
export function linkedPeers(ids: readonly string[], options: PeerOptions = {}, wall = 1_000) {
  const queue: Mail[] = [];
  const log: Mail[] = [];
  const peers = new Map<string, Peer>();
  for (const id of ids) {
    peers.set(
      id,
      new Peer(id, new HybridClock(id, () => wall), (to, message) => queue.push({ from: id, to, message }), options),
    );
  }
  const get = (id: string): Peer => {
    const peer = peers.get(id);
    if (!peer) throw new Error(`no peer ${id}`);
    return peer;
  };
  const pump = (): void => {
    for (let mail = queue.shift(); mail; mail = queue.shift()) {
      log.push(mail);
      get(mail.to).receive(mail.from, mail.message);
    }
  };
  /** The characters everything delivered so far took as text on the wire. */
  const characters = (): number => log.reduce((sum, mail) => sum + encodeMessage(mail).length, 0);
  const kinds = (): string[] => log.map((mail) => mail.message.kind);
  return { get, pump, log, queue, characters, kinds };
}
