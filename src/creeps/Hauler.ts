import { CreepJob } from "creeps/CreepJob";

export class Hauler extends CreepJob {
  public run(): void {
    this.updateWorkingState();

    if (!this.creep.memory.working) {
      this.collectEnergy();
      return;
    }

    // Clear container reservation once full and delivering
    delete this.creep.memory.targetContainerId;

    if (this.deliverEnergyToSpawnsAndTowers()) {
      return;
    }

    // Deliver excess energy to storage or non-source containers (e.g. controller container)
    if (this.creep.room.storage && this.creep.room.storage.store.getFreeCapacity(RESOURCE_ENERGY) > 0) {
      if (this.creep.transfer(this.creep.room.storage, RESOURCE_ENERGY) === ERR_NOT_IN_RANGE) {
        this.moveToTarget(this.creep.room.storage, "#ffffff");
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
        this.moveToTarget(sinkContainer, "#ffffff");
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
        this.moveToTarget(dropped, "#ffaa00");
      }
      return;
    }

    // 2. Tombstones
    const tombstone = this.creep.pos.findClosestByPath(FIND_TOMBSTONES, {
      filter: t => t.store[RESOURCE_ENERGY] >= 50
    });
    if (tombstone) {
      if (this.creep.withdraw(tombstone, RESOURCE_ENERGY) === ERR_NOT_IN_RANGE) {
        this.moveToTarget(tombstone, "#ffaa00");
      }
      return;
    }

    // 3. Spread across source containers so multiple haulers don't target the same container
    const target = this.pickSourceContainer();
    if (target) {
      if (this.creep.withdraw(target, RESOURCE_ENERGY) === ERR_NOT_IN_RANGE) {
        this.moveToTarget(target, "#ffaa00");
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
        this.moveToTarget(this.creep.room.storage, "#ffaa00");
      }
    }
  }

  private pickSourceContainer(): StructureContainer | null {
    // Keep existing reservation if it still has energy
    if (this.creep.memory.targetContainerId) {
      const existing = Game.getObjectById(this.creep.memory.targetContainerId);
      if (existing && existing.store[RESOURCE_ENERGY] >= 50) {
        return existing;
      }
      delete this.creep.memory.targetContainerId;
    }

    const sourceContainers = this.creep.room.find<StructureContainer>(FIND_STRUCTURES, {
      filter: (s): s is StructureContainer =>
        s.structureType === STRUCTURE_CONTAINER &&
        s.pos.findInRange(FIND_SOURCES, 1).length > 0 &&
        s.store[RESOURCE_ENERGY] >= 50
    });

    if (sourceContainers.length === 0) {
      return null;
    }

    const claimedByOthers = new Set<Id<StructureContainer>>();
    for (const name in Game.creeps) {
      const other = Game.creeps[name];
      if (
        other.name !== this.creep.name &&
        other.memory.role === "hauler" &&
        other.memory.room === this.creep.room.name &&
        !other.memory.working &&
        other.memory.targetContainerId
      ) {
        claimedByOthers.add(other.memory.targetContainerId);
      }
    }

    // Prefer unclaimed containers, sorted by highest energy
    const unclaimed = sourceContainers.filter(c => !claimedByOthers.has(c.id));
    const candidates = unclaimed.length > 0 ? unclaimed : sourceContainers;
    candidates.sort((a, b) => b.store[RESOURCE_ENERGY] - a.store[RESOURCE_ENERGY]);

    const chosen = candidates[0];
    this.creep.memory.targetContainerId = chosen.id;
    return chosen;
  }
}
