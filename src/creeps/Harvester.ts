import { CreepJob } from "creeps/CreepJob";
import { RoomCache } from "utils/RoomCache";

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
      if (!Game.getObjectById(this.containerId)) {
        delete this.creep.room.memory.creepAllocation[creep.name];
        this.containerId = undefined;
      } else {
        this.sourceId = this.resolveSourceForContainer(this.containerId);
      }
    }
  }

  public run(): void {
    const cache = RoomCache.get(this.creep.room);
    const hasCarry = this.creep.getActiveBodyparts(CARRY) > 0;

    if (!hasCarry || cache.hasHaulers) {
      if (!this.containerId) {
        this.claimSourceContainer(cache.sourceContainers);
      }

      if (this.containerId && this.sourceId) {
        this.runStaticMiner(this.containerId, this.sourceId);
        return;
      }
    }

    this.runMobileHarvester(cache.constructionSites);
  }

  private claimSourceContainer(sourceContainers: StructureContainer[]): void {
    const activelyAllocatedIds = new Set<Id<StructureContainer>>();
    const allocation = this.creep.room.memory.creepAllocation;
    for (const creepName in allocation) {
      const holder = Game.creeps[creepName];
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

    // At RCL 6+, if a Source Link is adjacent and we have CARRY capacity, deposit directly into the link
    if (this.creep.store.getCapacity(RESOURCE_ENERGY) > 0 && this.creep.store.getFreeCapacity(RESOURCE_ENERGY) === 0) {
      const cache = RoomCache.get(this.creep.room);
      const adjacentLink = cache.links.find(
        l => l.pos.inRangeTo(this.creep.pos, 1) && l.store.getFreeCapacity(RESOURCE_ENERGY) > 0
      );
      if (adjacentLink) {
        this.creep.transfer(adjacentLink, RESOURCE_ENERGY);
        return;
      }
    }

    this.creep.harvest(source);
  }

  private runMobileHarvester(sites: ConstructionSite[]): void {
    this.updateWorkingState();

    if (!this.creep.memory.working) {
      this.harvestClosestSource();
      return;
    }

    if (this.deliverEnergyToSpawnsAndTowers()) {
      return;
    }

    if (sites.length > 0) {
      const site = this.creep.pos.findClosestByRange(sites);
      if (site) {
        if (this.creep.build(site) === ERR_NOT_IN_RANGE) {
          this.moveToTarget(site, "#ffffff", 3);
        }
        return;
      }
    }

    this.upgradeController();
  }
}
