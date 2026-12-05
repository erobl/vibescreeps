import { CreepJob } from "creeps/CreepJob";

export class Hauler extends CreepJob {
  public run(): void {
    this.updateWorkingState();

    if (!this.creep.memory.working) {
      this.collectEnergy();
      return;
    }

    if (this.deliverEnergyToSpawnsAndTowers()) {
      return;
    }

    // Deliver excess energy to storage or non-source containers (e.g. controller container)
    if (this.creep.room.storage && this.creep.room.storage.store.getFreeCapacity(RESOURCE_ENERGY) > 0) {
      if (this.creep.transfer(this.creep.room.storage, RESOURCE_ENERGY) === ERR_NOT_IN_RANGE) {
        this.creep.moveTo(this.creep.room.storage, { visualizePathStyle: { stroke: "#ffffff" }, reusePath: 5 });
      }
      return;
    }

    const sinkContainer = this.creep.pos.findClosestByPath(FIND_STRUCTURES, {
      filter: (s): s is StructureContainer =>
        s.structureType === STRUCTURE_CONTAINER &&
        s.pos.findInRange(FIND_SOURCES, 1).length === 0 &&
        s.store.getFreeCapacity(RESOURCE_ENERGY) > 0
    });
    if (sinkContainer) {
      if (this.creep.transfer(sinkContainer, RESOURCE_ENERGY) === ERR_NOT_IN_RANGE) {
        this.creep.moveTo(sinkContainer, { visualizePathStyle: { stroke: "#ffffff" }, reusePath: 5 });
      }
    }
  }

  private collectEnergy(): void {
    // 1. Dropped energy
    const dropped = this.creep.pos.findClosestByPath(FIND_DROPPED_RESOURCES, {
      filter: r => r.resourceType === RESOURCE_ENERGY && r.amount >= 50
    });
    if (dropped) {
      if (this.creep.pickup(dropped) === ERR_NOT_IN_RANGE) {
        this.creep.moveTo(dropped, { visualizePathStyle: { stroke: "#ffaa00" }, reusePath: 5 });
      }
      return;
    }

    // 2. Tombstones
    const tombstone = this.creep.pos.findClosestByPath(FIND_TOMBSTONES, {
      filter: t => t.store[RESOURCE_ENERGY] >= 50
    });
    if (tombstone) {
      if (this.creep.withdraw(tombstone, RESOURCE_ENERGY) === ERR_NOT_IN_RANGE) {
        this.creep.moveTo(tombstone, { visualizePathStyle: { stroke: "#ffaa00" }, reusePath: 5 });
      }
      return;
    }

    // 3. Fullest source container
    const sourceContainers = this.creep.room.find<StructureContainer>(FIND_STRUCTURES, {
      filter: (s): s is StructureContainer =>
        s.structureType === STRUCTURE_CONTAINER &&
        s.pos.findInRange(FIND_SOURCES, 1).length > 0 &&
        s.store[RESOURCE_ENERGY] >= 50
    });

    if (sourceContainers.length > 0) {
      sourceContainers.sort((a, b) => b.store[RESOURCE_ENERGY] - a.store[RESOURCE_ENERGY]);
      const target = sourceContainers[0];
      if (this.creep.withdraw(target, RESOURCE_ENERGY) === ERR_NOT_IN_RANGE) {
        this.creep.moveTo(target, { visualizePathStyle: { stroke: "#ffaa00" }, reusePath: 5 });
      }
      return;
    }

    // 4. Fallback to storage if spawns/extensions need filling
    if (
      this.creep.room.storage &&
      this.creep.room.storage.store[RESOURCE_ENERGY] > 0 &&
      this.creep.room.energyAvailable < this.creep.room.energyCapacityAvailable
    ) {
      if (this.creep.withdraw(this.creep.room.storage, RESOURCE_ENERGY) === ERR_NOT_IN_RANGE) {
        this.creep.moveTo(this.creep.room.storage, { visualizePathStyle: { stroke: "#ffaa00" }, reusePath: 5 });
      }
    }
  }
}
