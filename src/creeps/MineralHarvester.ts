import { CreepJob } from "creeps/CreepJob";

/**
 * RCL 6+ mineral harvester: harvests from the room's Mineral (only on ticks when the
 * Extractor cooldown is 0 to avoid wasted intents) and deposits into Terminal or Storage.
 */
export class MineralHarvester extends CreepJob {
  public run(): void {
    const used = this.creep.store.getUsedCapacity();
    if (this.creep.memory.working && used === 0) {
      this.creep.memory.working = false;
    } else if (!this.creep.memory.working && this.creep.store.getFreeCapacity() === 0) {
      this.creep.memory.working = true;
    }

    const minerals = this.creep.room.find(FIND_MINERALS);
    const mineral = minerals.length > 0 ? minerals[0] : null;

    // If mineral is depleted and we still hold some, go deposit before expiring
    if (!this.creep.memory.working && mineral && mineral.mineralAmount === 0 && used > 0) {
      this.creep.memory.working = true;
    }

    if (this.creep.memory.working) {
      this.depositMinerals();
      return;
    }

    if (!mineral || mineral.mineralAmount === 0) {
      return;
    }

    if (!this.creep.pos.inRangeTo(mineral.pos, 1)) {
      this.moveToTarget(mineral, "#cc66ff");
      return;
    }

    const extractors = mineral.pos.lookFor(LOOK_STRUCTURES).filter(s => s.structureType === STRUCTURE_EXTRACTOR) as StructureExtractor[];
    if (extractors.length === 0 || extractors[0].cooldown > 0) {
      return;
    }

    this.creep.harvest(mineral);
  }

  private depositMinerals(): void {
    const resourceType = Object.keys(this.creep.store)[0] as ResourceConstant | undefined;
    if (!resourceType) {
      return;
    }

    const terminal = this.creep.room.terminal;
    const storage = this.creep.room.storage;
    const target =
      terminal && terminal.store.getFreeCapacity(resourceType) > 0 && (terminal.store[resourceType] ?? 0) < 20000
        ? terminal
        : storage && storage.store.getFreeCapacity(resourceType) > 0
          ? storage
          : terminal;

    if (!target) {
      return;
    }

    if (this.creep.transfer(target, resourceType) === ERR_NOT_IN_RANGE) {
      this.moveToTarget(target, "#cc66ff");
    }
  }
}
