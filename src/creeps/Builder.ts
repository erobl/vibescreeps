import { CreepJob } from "creeps/CreepJob";
import { RoomCache } from "utils/RoomCache";
import { getWallRepairTarget } from "managers/RoomManager";

const FORTIFY_BAND_STEP = 100000;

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

    // During active siege (DEFCON >= 1), actively repair threatened walls/ramparts ahead of normal building
    if ((this.creep.room.memory.defcon ?? 0) >= 1 && cache.hostiles.length > 0) {
      const siegeWall = this.findSiegeWall(cache.structures, cache.hostiles);
      if (siegeWall) {
        if (this.creep.repair(siegeWall) === ERR_NOT_IN_RANGE) {
          this.moveToTarget(siegeWall, "#ff5500", 3);
        }
        return;
      }
    }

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

    // Fallback 2: fortify walls & ramparts evenly in 100k bands up to getWallRepairTarget() (100 HP/energy)
    const wallTarget = this.findWallToFortify(cache.structures);
    if (wallTarget) {
      if (this.creep.repair(wallTarget) === ERR_NOT_IN_RANGE) {
        this.moveToTarget(wallTarget, "#00ccff", 3);
      }
      return;
    }

    // Fallback 3: upgrade controller so builder is never idle
    this.upgradeController();
  }

  private findSiegeWall(structures: Structure[], hostiles: Creep[]): Structure | null {
    const walls = structures.filter(
      s =>
        (s.structureType === STRUCTURE_WALL || s.structureType === STRUCTURE_RAMPART) &&
        s.hits !== undefined &&
        s.hitsMax !== undefined &&
        s.hits < s.hitsMax
    );
    if (walls.length === 0) {
      return null;
    }

    // Prefer walls/ramparts within range 4 of a hostile, sorted by lowest HP
    const threatened = walls.filter(w => hostiles.some(h => h.pos.inRangeTo(w.pos, 4)));
    const pool = threatened.length > 0 ? threatened : walls;
    pool.sort((a, b) => a.hits - b.hits);
    return pool[0];
  }

  private findWallToFortify(structures: Structure[]): Structure | null {
    const targetCap = getWallRepairTarget(this.creep.room);
    const plannedTiles = this.creep.room.memory?.wallPlan?.tiles;
    const plannedWallKeys =
      plannedTiles && plannedTiles.length > 0
        ? new Set<number>(plannedTiles.map(t => t.y * 50 + t.x))
        : null;
    const isManagedWall = (s: Structure): boolean => {
      if (s.structureType !== STRUCTURE_WALL && s.structureType !== STRUCTURE_RAMPART) {
        return false;
      }
      if (!plannedWallKeys) {
        return true;
      }
      return s.structureType === STRUCTURE_RAMPART || plannedWallKeys.has(s.pos.y * 50 + s.pos.x);
    };

    const lowWalls = structures.filter(
      s =>
        isManagedWall(s) &&
        s.hits !== undefined &&
        s.hitsMax !== undefined &&
        s.hits < Math.min(s.hitsMax, targetCap)
    );
    if (lowWalls.length === 0) {
      delete this.creep.memory.repairTargetId;
      return null;
    }

    // Raise perimeter evenly in 100k HP bands, advancing once minHits is within 10k of the band
    // boundary so minor rampart decay (300 HP/100t) can never trap builders at 100k.
    let minHits = lowWalls[0].hits;
    for (let i = 1; i < lowWalls.length; i++) {
      if (lowWalls[i].hits < minHits) {
        minHits = lowWalls[i].hits;
      }
    }
    const bandCeiling = Math.min(
      targetCap,
      Math.max(50000, (Math.floor((minHits + 10000) / FORTIFY_BAND_STEP) + 1) * FORTIFY_BAND_STEP)
    );

    if (this.creep.memory.repairTargetId) {
      const locked = Game.getObjectById(this.creep.memory.repairTargetId);
      if (
        locked &&
        locked.room.name === this.creep.room.name &&
        isManagedWall(locked) &&
        locked.hits !== undefined &&
        locked.hitsMax !== undefined &&
        locked.hits < Math.min(locked.hitsMax, bandCeiling)
      ) {
        return locked;
      }
      delete this.creep.memory.repairTargetId;
    }

    lowWalls.sort((a, b) => {
      if (a.hits !== b.hits) {
        return a.hits - b.hits;
      }
      return this.creep.pos.getRangeTo(a) - this.creep.pos.getRangeTo(b);
    });

    this.creep.memory.repairTargetId = lowWalls[0].id;
    return lowWalls[0];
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
      case STRUCTURE_RAMPART:
        return 3;
      case STRUCTURE_TOWER:
        return 4;
      case STRUCTURE_STORAGE:
      case STRUCTURE_EXTRACTOR:
        return 5;
      case STRUCTURE_TERMINAL:
      case STRUCTURE_LAB:
        return 6;
      case STRUCTURE_ROAD:
        return 7;
      default:
        return 10;
    }
  }
}
