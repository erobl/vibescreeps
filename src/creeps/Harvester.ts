import { CreepJob } from "creeps/CreepJob";

export class Harvester extends CreepJob {
  private containerId: Id<StructureContainer> | undefined;
  private sourceId: Id<Source> | undefined;

  public constructor(creep: Creep) {
    super(creep);

    if (!this.creep.room.memory.creepAllocation) {
      this.creep.room.memory.creepAllocation = {};
    }
    if (!this.creep.room.memory.containerSource) {
      this.creep.room.memory.containerSource = {};
    }

    this.containerId = this.creep.room.memory.creepAllocation[creep.name];
    if (this.containerId) {
      // Clear stale allocation if container was destroyed
      if (!Game.getObjectById(this.containerId)) {
        delete this.creep.room.memory.creepAllocation[creep.name];
        this.containerId = undefined;
      } else {
        this.sourceId = this.resolveSourceForContainer(this.containerId);
      }
    }
  }

  public run(): void {
    const hasCarry = this.creep.getActiveBodyparts(CARRY) > 0;
    const hasHaulers = this.roomHasHaulers();

    // Use static container mining if we have no CARRY parts, or if haulers are active and a source container exists
    if (!hasCarry || hasHaulers) {
      if (!this.containerId) {
        this.claimSourceContainer();
      }

      if (this.containerId && this.sourceId) {
        this.runStaticMiner(this.containerId, this.sourceId);
        return;
      }
    }

    // Fallback / RCL 1 bootstrap mode: harvest and deliver energy directly
    this.runMobileHarvester();
  }

  private roomHasHaulers(): boolean {
    for (const name in Game.creeps) {
      const c = Game.creeps[name];
      if (c.memory.role === "hauler" && c.memory.room === this.creep.room.name) {
        return true;
      }
    }
    return false;
  }

  private claimSourceContainer(): void {
    const sourceContainers = this.creep.room.find<StructureContainer>(FIND_STRUCTURES, {
      filter: (s): s is StructureContainer =>
        s.structureType === STRUCTURE_CONTAINER && s.pos.findInRange(FIND_SOURCES, 1).length > 0
    });

    const activelyAllocatedIds = new Set<Id<StructureContainer>>();
    const allocation = this.creep.room.memory.creepAllocation;
    for (const creepName in allocation) {
      const holder = Game.creeps[creepName];
      // Treat containers held by missing or dying (< 50 TTL) harvesters as ready for handoff
      if (holder && (holder.ticksToLive === undefined || holder.ticksToLive >= 50)) {
        activelyAllocatedIds.add(allocation[creepName]);
      }
    }

    for (const container of sourceContainers) {
      if (!activelyAllocatedIds.has(container.id)) {
        this.creep.room.memory.creepAllocation[this.creep.name] = container.id;
        this.containerId = container.id;
        this.sourceId = this.resolveSourceForContainer(container.id);
        return;
      }
    }
  }

  private resolveSourceForContainer(containerId: Id<StructureContainer>): Id<Source> | undefined {
    const cached = this.creep.room.memory.containerSource[containerId];
    if (cached && Game.getObjectById(cached)) {
      return cached;
    }

    const container = Game.getObjectById(containerId);
    if (!container) {
      return undefined;
    }

    const sources = container.pos.findInRange(FIND_SOURCES, 1);
    if (sources.length > 0) {
      this.creep.room.memory.containerSource[containerId] = sources[0].id;
      return sources[0].id;
    }

    return undefined;
  }

  private runStaticMiner(containerId: Id<StructureContainer>, sourceId: Id<Source>): void {
    const container = Game.getObjectById(containerId);
    const source = Game.getObjectById(sourceId);
    if (!container || !source) {
      return;
    }

    if (!this.creep.pos.isEqualTo(container.pos)) {
      this.moveToTarget(container.pos, "#ffaa00", 0);
      return;
    }

    this.creep.harvest(source);
  }

  private runMobileHarvester(): void {
    this.updateWorkingState();

    if (!this.creep.memory.working) {
      this.harvestClosestSource();
      return;
    }

    if (this.deliverEnergyToSpawnsAndTowers()) {
      return;
    }

    // If spawns/extensions/towers are full, help build or upgrade so we never sit idle
    const site = this.creep.pos.findClosestByPath(FIND_CONSTRUCTION_SITES);
    if (site) {
      if (this.creep.build(site) === ERR_NOT_IN_RANGE) {
        this.moveToTarget(site, "#ffffff", 3);
      }
      return;
    }

    this.upgradeController();
  }
}
