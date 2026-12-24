import type { Transport } from "../../src/server/connection";
import { FrameReader, type Frame } from "../../src/server/frames";

/**
 * A `Transport` that keeps what was written to it, and reads it back as frames, so a test can
 * look at what a connection sent to its client.
 */
export class FakeTransport implements Transport {
  readonly written: Buffer[] = [];
  ended = false;
  destroyed = false;
  private readonly reader = new FrameReader();

  write(bytes: Buffer): void {
    this.written.push(bytes);
  }

  end(): void {
    this.ended = true;
  }

  destroy(): void {
    this.destroyed = true;
  }

  /** The frames written since the last call. */
  frames(): Frame[] {
    const frames = this.written.flatMap((bytes) => this.reader.push(bytes));
    this.written.length = 0;
    return frames;
  }
}
