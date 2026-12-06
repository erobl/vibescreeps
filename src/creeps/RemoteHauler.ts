import { CreepJob } from "creeps/CreepJob";
import { RoomCache } from "utils/RoomCache";

export class RemoteHauler extends CreepJob {
  public run(): void {
    this.updateWorkingState();

    const targetRoom = this.creep.memory.targetRoom;
    const homeRoomName = this.creep.memory.room;
    if (!targetRoom || !homeRoomName) {
      return;
    }

    const homeRoom = Game.rooms[homeRoomName];
    const intel = homeRoom?.memory.remoteRooms?.[targetRoom];

    if (!this.creep.memory.working) {
      // Collecting in remote room
      if (this.creep.room.name !== targetRoom) {
        if (intel && intel.hasHostiles) {
          return;
        }
        this.moveToTarget(new RoomPosition(25, 25, targetRoom), "#ffaa00", 20);
        return;
      }

      const hostiles = this.creep.room.find(FIND_HOSTILE_CREEPS);
      if (intel) {
        intel.hasHostiles = hostiles.length > 0;
      }
      if (hostiles.length > 0) {
        this.moveToTarget(new RoomPosition(25, 25, homeRoomName), "#ff3333", 20);
        return;
      }

      const cache = RoomCache.get(this.creep.room);
      if (cache.droppedEnergy.length > 0 || cache.tombstonesWithEnergy.length > 0 || cache.energyStructures.length > 0) {
        this.acquireEnergy(false);
        return;
      }

      // No energy to pick up yet: move off the border and stage near the remote source
      const waitTarget = cache.sources.length > 0 ? cache.sources[0].pos : new RoomPosition(25, 25, targetRoom);
      if (!this.creep.pos.inRangeTo(waitTarget, 3) || this.isOnRoomEdge()) {
        this.moveToTarget(waitTarget, "#ffaa00", 3);
      }
      return;
    }

    // Delivering back to home room
    if (this.creep.room.name !== homeRoomName) {
      if (homeRoom?.storage) {
        this.moveToTarget(homeRoom.storage, "#ffffff", 1);
      } else {
        this.moveToTarget(new RoomPosition(25, 25, homeRoomName), "#ffffff", 20);
      }
      return;
    }

    if (this.creep.room.storage && this.creep.room.storage.store.getFreeCapacity(RESOURCE_ENERGY) > 0) {
      if (this.creep.transfer(this.creep.room.storage, RESOURCE_ENERGY) === ERR_NOT_IN_RANGE) {
        this.moveToTarget(this.creep.room.storage, "#ffffff", 1);
      }
      return;
    }

    this.deliverEnergyToSpawnsAndTowers();
  }

  private isOnRoomEdge(): boolean {
    const { x, y } = this.creep.pos;
    return x === 0 || x === 49 || y === 0 || y === 49;
  }
}
