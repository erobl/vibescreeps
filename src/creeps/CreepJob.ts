export type CreepRole = "harvester" | "hauler" | "upgrader" | "builder" | "defender";

export abstract class CreepJob {
  public creep: Creep;
  public sourceRoom: Room | undefined;

  public constructor(creep: Creep) {
    this.creep = creep;
    const sourceRoomName = creep.memory.sourceRoom ?? creep.memory.source_room;
    this.sourceRoom = sourceRoomName ? Game.rooms[sourceRoomName] : undefined;
  }

  public abstract run(): void;

  /**
   * Standard Screeps state toggle: switch to working when full, and stop working when empty.
   */
  protected updateWorkingState(): void {
    if (this.creep.memory.working && this.creep.store[RESOURCE_ENERGY] === 0) {
      this.creep.memory.working = false;
    } else if (!this.creep.memory.working && this.creep.store.getFreeCapacity() === 0) {
      this.creep.memory.working = true;
    }
  }

  /**
   * Collects energy from dropped piles, tombstones, storage, or containers.
   * Optionally falls back to harvesting a source directly (useful at RCL 1 before containers/haulers exist).
   */
  protected acquireEnergy(allowHarvest: boolean): void {
    // 1. Pick up significant dropped energy
    const dropped = this.creep.pos.findClosestByPath(FIND_DROPPED_RESOURCES, {
      filter: resource => resource.resourceType === RESOURCE_ENERGY && resource.amount >= 50
    });
    if (dropped) {
      if (this.creep.pickup(dropped) === ERR_NOT_IN_RANGE) {
        this.creep.moveTo(dropped, { visualizePathStyle: { stroke: "#ffaa00" }, reusePath: 5 });
      }
      return;
    }

    // 2. Withdraw from tombstones with energy
    const tombstone = this.creep.pos.findClosestByPath(FIND_TOMBSTONES, {
      filter: t => t.store[RESOURCE_ENERGY] >= 50
    });
    if (tombstone) {
      if (this.creep.withdraw(tombstone, RESOURCE_ENERGY) === ERR_NOT_IN_RANGE) {
        this.creep.moveTo(tombstone, { visualizePathStyle: { stroke: "#ffaa00" }, reusePath: 5 });
      }
      return;
    }

    // 3. Withdraw from storage or containers with energy
    const energyStructure = this.creep.pos.findClosestByPath(FIND_STRUCTURES, {
      filter: (s): s is StructureContainer | StructureStorage =>
        (s.structureType === STRUCTURE_STORAGE || s.structureType === STRUCTURE_CONTAINER) &&
        s.store[RESOURCE_ENERGY] >= 50
    });
    if (energyStructure) {
      if (this.creep.withdraw(energyStructure, RESOURCE_ENERGY) === ERR_NOT_IN_RANGE) {
        this.creep.moveTo(energyStructure, { visualizePathStyle: { stroke: "#ffaa00" }, reusePath: 5 });
      }
      return;
    }

    // 4. Fallback: harvest directly from a source
    if (allowHarvest) {
      this.harvestClosestSource();
    }
  }

  /**
   * Harvests from the creep's assigned source (if set and active) or the closest active source.
   */
  protected harvestClosestSource(): void {
    let source: Source | null = null;
    if (this.creep.memory.sourceId) {
      const assigned = Game.getObjectById(this.creep.memory.sourceId);
      if (assigned && assigned.energy > 0) {
        source = assigned;
      }
    }

    if (!source) {
      source = this.creep.pos.findClosestByPath(FIND_SOURCES_ACTIVE);
    }

    if (source) {
      if (this.creep.harvest(source) === ERR_NOT_IN_RANGE) {
        this.creep.moveTo(source, { visualizePathStyle: { stroke: "#ffaa00" }, reusePath: 5 });
      }
    }
  }

  /**
   * Delivers energy to the closest spawn, extension, or tower needing energy.
   * Returns true if a delivery target was found.
   */
  protected deliverEnergyToSpawnsAndTowers(): boolean {
    const spawnOrExt = this.creep.pos.findClosestByPath(FIND_MY_STRUCTURES, {
      filter: (s): s is StructureSpawn | StructureExtension =>
        (s.structureType === STRUCTURE_SPAWN || s.structureType === STRUCTURE_EXTENSION) &&
        s.store.getFreeCapacity(RESOURCE_ENERGY) > 0
    });

    if (spawnOrExt) {
      if (this.creep.transfer(spawnOrExt, RESOURCE_ENERGY) === ERR_NOT_IN_RANGE) {
        this.creep.moveTo(spawnOrExt, { visualizePathStyle: { stroke: "#ffffff" }, reusePath: 5 });
      }
      return true;
    }

    const tower = this.creep.pos.findClosestByPath(FIND_MY_STRUCTURES, {
      filter: (s): s is StructureTower =>
        s.structureType === STRUCTURE_TOWER && s.store.getFreeCapacity(RESOURCE_ENERGY) > 200
    });

    if (tower) {
      if (this.creep.transfer(tower, RESOURCE_ENERGY) === ERR_NOT_IN_RANGE) {
        this.creep.moveTo(tower, { visualizePathStyle: { stroke: "#ffffff" }, reusePath: 5 });
      }
      return true;
    }

    return false;
  }

  /**
   * Upgrades the room controller.
   */
  protected upgradeController(): void {
    const controller = this.creep.room.controller;
    if (!controller) {
      return;
    }
    if (this.creep.upgradeController(controller) === ERR_NOT_IN_RANGE) {
      this.creep.moveTo(controller, { visualizePathStyle: { stroke: "#ffffff" }, reusePath: 5 });
    }
  }
}
