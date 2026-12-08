const TERMINAL_INTERVAL = 20;
const SEND_CHUNK = 5000;

/**
 * Manages inter-room energy balancing via RCL 6+ Terminals.
 * Beams surplus energy to owned colonies with low storage or active DEFCON >= 2.
 */
export class TerminalManager {
  private room: Room;

  public constructor(room: Room) {
    this.room = room;
  }

  public run(): void {
    if (Game.time % TERMINAL_INTERVAL !== 0) {
      return;
    }

    const terminal = this.room.terminal;
    const storage = this.room.storage;
    if (!terminal || !storage || terminal.cooldown > 0) {
      return;
    }

    if (storage.store[RESOURCE_ENERGY] < 100000 || terminal.store[RESOURCE_ENERGY] < SEND_CHUNK * 2) {
      return;
    }

    // Prioritize owned rooms under siege (DEFCON >= 2), then lowest-storage owned room below 50k
    let bestTarget: Room | null = null;
    let bestScore = Number.MAX_SAFE_INTEGER;

    for (const roomName in Game.rooms) {
      if (roomName === this.room.name) {
        continue;
      }
      const other = Game.rooms[roomName];
      if (!other.controller || !other.controller.my || !other.terminal) {
        continue;
      }
      if (other.terminal.store.getFreeCapacity(RESOURCE_ENERGY) < SEND_CHUNK) {
        continue;
      }

      const otherStorageEnergy = other.storage ? other.storage.store[RESOURCE_ENERGY] : 0;
      const underSiege = (other.memory.defcon ?? 0) >= 2 && otherStorageEnergy < 100000;
      if (!underSiege && otherStorageEnergy >= 50000) {
        continue;
      }

      const score = underSiege ? otherStorageEnergy - 1000000 : otherStorageEnergy;
      if (score < bestScore) {
        bestScore = score;
        bestTarget = other;
      }
    }

    if (!bestTarget) {
      return;
    }

    const txCost = Game.market.calcTransactionCost(SEND_CHUNK, this.room.name, bestTarget.name);
    if (terminal.store[RESOURCE_ENERGY] >= SEND_CHUNK + txCost) {
      terminal.send(RESOURCE_ENERGY, SEND_CHUNK, bestTarget.name, "Empire energy balance");
    }
  }
}
