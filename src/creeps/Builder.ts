import { CreepJob } from "creeps/CreepJob";
import { RoomCache } from "utils/RoomCache";

export class Builder extends CreepJob {
  public run(): void {
    this.updateWorkingState();

    if (!this.creep.memory.working) {
      this.acquireEnergy(true);
      return;
    }

    if (this.needsEmergencySpawnFill() && this.deliverEnergyToSpawnsAndTowers()) {
      return;
    }

    const cache = RoomCache.get(this.creep.room);

    const site = this.findPrioritySite(
      cache.constructionSites,
      cache.extensions.length,
      cache.sourceContainers.length,
      cache.sources
    );
    if (site) {
      if (this.creep.build(site) === ERR_NOT_IN_RANGE) {
        this.moveToTarget(site, "#00ff88", 3);
      }
      return;
    }

    // Fallback 1: repair damaged non-wall structures (prioritizing containers, then roads/other structures below 90% HP)
    const damagedContainers = cache.containers.filter(c => c.hits < c.hitsMax * 0.85);
    const damaged =
      damagedContainers.length > 0
        ? damagedContainers
        : cache.structures.filter(
            s => s.structureType !== STRUCTURE_WALL && s.structureType !== STRUCTURE_RAMPART && s.hits < s.hitsMax * 0.9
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
    sourceContainerCount: number,
    sources: Source[]
  ): ConstructionSite | null {
    if (sites.length === 0) {
      return null;
    }

    const rushSourceContainers = extensionCount >= 2 && sourceContainerCount < sources.length;
    let bestSite = sites[0];
    let bestPrio = this.getSitePriority(bestSite, rushSourceContainers, sources);
    let bestRange = this.creep.pos.getRangeTo(bestSite);

    for (let i = 1; i < sites.length; i++) {
      const candidate = sites[i];
      const prio = this.getSitePriority(candidate, rushSourceContainers, sources);
      const range = this.creep.pos.getRangeTo(candidate);
      if (prio < bestPrio || (prio === bestPrio && range < bestRange)) {
        bestSite = candidate;
        bestPrio = prio;
        bestRange = range;
      }
    }

    return bestSite;
  }

  private getSitePriority(site: ConstructionSite, rushSourceContainers: boolean, sources: Source[]): number {
    switch (site.structureType) {
      case STRUCTURE_SPAWN:
        return 1;
      case STRUCTURE_LINK:
        return 2;
      case STRUCTURE_CONTAINER: {
        const isSourceContainer = sources.some(src => src.pos.inRangeTo(site.pos, 1));
        return rushSourceContainers && isSourceContainer ? 2 : 4;
      }
      case STRUCTURE_EXTENSION:
        return rushSourceContainers ? 4 : 3;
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
