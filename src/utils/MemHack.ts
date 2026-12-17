/**
 * Heap-cached Memory bypass ("MemHack"):
 * Keeps the parsed Memory object on the V8 global heap between consecutive ticks on the same
 * isolate so Screeps skips `JSON.parse(RawMemory.get())` on every tick (~0.5-1.5 CPU saved).
 */
export class MemHack {
  private static memory: Memory | undefined;
  private static lastTick = -1;

  public static pretick(): void {
    if (typeof RawMemory === "undefined" || typeof Game === "undefined") {
      return;
    }

    const g = global as unknown as { Memory?: Memory };
    const raw = RawMemory as unknown as { _parsed?: Memory };

    if (this.memory && this.lastTick === Game.time - 1) {
      delete g.Memory;
      g.Memory = this.memory;
      // eslint-disable-next-line no-underscore-dangle
      raw._parsed = this.memory;
    } else {
      // First tick after global reset or tick gap: let Screeps parse RawMemory once, then cache it
      this.memory = g.Memory;
    }

    this.lastTick = Game.time;
  }
}
