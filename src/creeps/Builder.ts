import { CreepJob } from "creeps/CreepJob";
import { RoomCache } from "utils/RoomCache";

export class Builder extends CreepJob {
  public run(): void {
    this.updateWorkingState();

    if (!this.creep.memory.working) {
      this.acquireEnergy(true);
      return;
    }

    const cache = RoomCache.get(this.creep.room);

    const site = this.findPrioritySite(cache.constructionSites, cache.extensions.length, cache.containers.length);
    if (site) {
      if (this.creep.build(site) === ERR_NOT_IN_RANGE) {
        this.moveToTarget(site, "#00ff88", 3);
      }
      return;
    }

    // Fallback 1: repair damaged non-wall structures (containers, roads, etc.)
    const damaged = cache.structures.filter(
      s => s.structureType !== STRUCTURE_WALL && s.structureType !== STRUCTURE_RAMPART && s.hits < s.hitsMax * 0.8
    );
    if (damaged.length > 0) {
      const repairTarget = this.creep.pos.findClosestByRange(damaged);
      if (repairTarget) {
        if (this.creep.repair(repairTarget) === ERR_NOT_IN_RANGE) {
          this.moveToTarget(repairTarget, "#00ccff", 3);
        }
        return;
      }
    }

    // Fallback 2: upgrade controller so builder is never idle
    this.upgradeController();
  }

  private findPrioritySite(
    sites: ConstructionSite[],
    extensionCount: number,
    containerCount: number
  ): ConstructionSite | null {
    if (sites.length === 0) {
      return null;
    }

    const rushContainer = extensionCount >= 2 && containerCount === 0;
    let bestSite = sites[0];
    let bestPrio = this.getSitePriority(bestSite.structureType, rushContainer);
    let bestRange = this.creep.pos.getRangeTo(bestSite);

    for (let i = 1; i < sites.length; i++) {
      const candidate = sites[i];
      const prio = this.getSitePriority(candidate.structureType, rushContainer);
      const range = this.creep.pos.getRangeTo(candidate);
      if (prio < bestPrio || (prio === bestPrio && range < bestRange)) {
        bestSite = candidate;
        bestPrio = prio;
        bestRange = range;
      }
    }

    return bestSite;
  }

  private getSitePriority(structureType: BuildableStructureConstant, rushContainer: boolean): number {
    switch (structureType) {
      case STRUCTURE_SPAWN:
        return 1;
      case STRUCTURE_CONTAINER:
        return rushContainer ? 2 : 3;
      case STRUCTURE_EXTENSION:
        return rushContainer ? 3 : 2;
      case STRUCTURE_TOWER:
        return 4;
      case STRUCTURE_STORAGE:
        return 5;
      case STRUCTURE_ROAD:
        return 6;
      default:
        return 10;
    }
  }
}
