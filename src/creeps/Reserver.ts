import { CreepJob } from "creeps/CreepJob";

export class Reserver extends CreepJob {
  public run(): void {
    const targetRoom = this.creep.memory.targetRoom;
    if (!targetRoom) {
      return;
    }

    if (this.creep.room.name !== targetRoom) {
      this.moveToTarget(new RoomPosition(25, 25, targetRoom), "#aa66ff", 20);
      return;
    }

    const controller = this.creep.room.controller;
    if (!controller) {
      return;
    }

    // Keep intel reservation timer fresh
    const homeRoom = Game.rooms[this.creep.memory.room];
    const intel = homeRoom?.memory.remoteRooms?.[targetRoom];
    if (intel) {
      intel.hasHostiles = this.creep.room.find(FIND_HOSTILE_CREEPS).length > 0;
      intel.reservationTicks = controller.reservation ? controller.reservation.ticksToEnd : 0;
    }

    if (controller.sign && controller.sign.text && this.creep.pos.inRangeTo(controller.pos, 1)) {
      this.creep.signController(controller, "");
    }

    if (this.creep.reserveController(controller) === ERR_NOT_IN_RANGE) {
      this.moveToTarget(controller, "#aa66ff", 1);
    }
  }
}
