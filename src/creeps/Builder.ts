import { CreepJob } from "creeps/CreepJob";

export class Builder extends CreepJob {
  public run(): void {
    this.updateWorkingState();

    if (!this.creep.memory.working) {
      this.acquireEnergy(true);
      return;
    }

    const site = this.findPrioritySite();
    if (site) {
      if (this.creep.build(site) === ERR_NOT_IN_RANGE) {
        this.moveToTarget(site, "#00ff88", 3);
      }
      return;
    }

    // Fallback 1: repair damaged non-wall structures (containers, roads, etc.)
    const repairTarget = this.creep.pos.findClosestByPath(FIND_STRUCTURES, {
      filter: s =>
        s.structureType !== STRUCTURE_WALL &&
        s.structureType !== STRUCTURE_RAMPART &&
        s.hits < s.hitsMax * 0.8
    });
    if (repairTarget) {
      if (this.creep.repair(repairTarget) === ERR_NOT_IN_RANGE) {
        this.moveToTarget(repairTarget, "#00ccff", 3);
      }
      return;
    }

    // Fallback 2: upgrade controller so builder is never idle
    this.upgradeController();
  }

  private findPrioritySite(): ConstructionSite | null {
    const sites = this.creep.room.find(FIND_CONSTRUCTION_SITES);
    if (sites.length === 0) {
      return null;
    }

    const extensionCount = this.creep.room.find(FIND_MY_STRUCTURES, {
      filter: s => s.structureType === STRUCTURE_EXTENSION
    }).length;
    const containerCount = this.creep.room.find(FIND_STRUCTURES, {
      filter: s => s.structureType === STRUCTURE_CONTAINER
    }).length;
    const rushContainer = extensionCount >= 2 && containerCount === 0;

    sites.sort((a, b) => {
      const prioA = this.getSitePriority(a.structureType, rushContainer);
      const prioB = this.getSitePriority(b.structureType, rushContainer);
      if (prioA !== prioB) {
        return prioA - prioB;
      }
      return this.creep.pos.getRangeTo(a) - this.creep.pos.getRangeTo(b);
    });

    return sites[0];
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
