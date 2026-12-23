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

    // 1. Always build the initial Spawn construction site first if no Spawn exists yet
    const spawnSite = cache.constructionSites.find(s => s.structureType === STRUCTURE_SPAWN);
    if (spawnSite) {
      if (this.creep.build(spawnSite) === ERR_NOT_IN_RANGE) {
        this.moveToTarget(spawnSite, "#00ff88", 3);
      }
      return;
    }

    // 2. Once Spawn exists, fill Spawn/Extensions first whenever the room has no local harvesters/haulers yet
    const hasLocalEconomy = cache.myCreeps.some(
      c => c.memory.room === this.creep.room.name && (c.memory.role === "harvester" || c.memory.role === "hauler")
    );
    if (
      cache.spawns.length > 0 &&
      (!hasLocalEconomy || this.creep.room.energyAvailable < 300) &&
      this.creep.room.energyAvailable < this.creep.room.energyCapacityAvailable &&
      this.deliverEnergyToSpawnsAndTowers()
    ) {
      return;
    }

    // 3. Build remaining construction sites (containers, extensions, towers, etc.)
    if (cache.constructionSites.length > 0) {
      const targetSite = this.creep.pos.findClosestByRange(cache.constructionSites);
      if (targetSite) {
        if (this.creep.build(targetSite) === ERR_NOT_IN_RANGE) {
          this.moveToTarget(targetSite, "#00ff88", 3);
        }
        return;
      }
    }

    // 4. Upgrade the controller to RCL 2+
    this.upgradeController();
  }
}
