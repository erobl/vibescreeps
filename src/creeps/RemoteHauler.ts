import { CreepJob } from "creeps/CreepJob";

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

      this.acquireEnergy(false);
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
}
