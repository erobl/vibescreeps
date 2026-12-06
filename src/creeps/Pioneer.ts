import { CreepJob } from "creeps/CreepJob";
import { RoomCache } from "utils/RoomCache";

export class Pioneer extends CreepJob {
  public run(): void {
    const targetRoom = this.creep.memory.targetRoom;
    if (!targetRoom) {
      return;
    }

    if (this.creep.room.name !== targetRoom) {
      this.moveToTarget(new RoomPosition(25, 25, targetRoom), "#00ffaa", 15);
      return;
    }

    this.updateWorkingState();

    if (!this.creep.memory.working) {
      // Collect from ruins/dropped/containers first, otherwise harvest directly from a source
      const ruins = this.creep.room.find(FIND_RUINS, {
        filter: r => r.store[RESOURCE_ENERGY] >= 50
      });
      if (ruins.length > 0) {
        const ruin = this.creep.pos.findClosestByRange(ruins);
        if (ruin) {
          if (this.creep.withdraw(ruin, RESOURCE_ENERGY) === ERR_NOT_IN_RANGE) {
            this.moveToTarget(ruin, "#ffaa00");
          }
          return;
        }
      }

      this.acquireEnergy(true);
      return;
    }

    const cache = RoomCache.get(this.creep.room);

    // 1. Prioritize building the initial Spawn site (and then any other construction sites)
    if (cache.constructionSites.length > 0) {
      const spawnSite = cache.constructionSites.find(s => s.structureType === STRUCTURE_SPAWN);
      const targetSite = spawnSite ?? this.creep.pos.findClosestByRange(cache.constructionSites);
      if (targetSite) {
        if (this.creep.build(targetSite) === ERR_NOT_IN_RANGE) {
          this.moveToTarget(targetSite, "#00ff88", 3);
        }
        return;
      }
    }

    // 2. Once Spawn is built, help fill Spawn/Extensions until the new room's own harvesters take over
    if (this.creep.room.energyAvailable < 300 && this.deliverEnergyToSpawnsAndTowers()) {
      return;
    }

    // 3. Upgrade the controller to RCL 2
    this.upgradeController();
  }
}
