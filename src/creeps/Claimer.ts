import { CreepJob } from "creeps/CreepJob";

export class Claimer extends CreepJob {
  public run(): void {
    const targetRoom = this.creep.memory.targetRoom;
    if (!targetRoom) {
      return;
    }

    if (this.creep.room.name !== targetRoom) {
      this.moveToTarget(new RoomPosition(25, 25, targetRoom), "#ff00ff", 15);
      return;
    }

    const controller = this.creep.room.controller;
    if (!controller) {
      return;
    }

    if (controller.my) {
      this.creep.signController(controller, "VibeScreeps");
      this.creep.suicide();
      return;
    }

    const res = this.creep.claimController(controller);
    if (res === ERR_NOT_IN_RANGE) {
      this.moveToTarget(controller, "#ff00ff", 1);
    } else if (res === ERR_GCL_NOT_ENOUGH) {
      console.log(`Claimer: GCL not enough to claim ${targetRoom}`);
    }
  }
}
