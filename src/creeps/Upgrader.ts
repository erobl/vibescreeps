import { CreepJob } from "creeps/CreepJob";
import { RoomCache } from "utils/RoomCache";

export class Upgrader extends CreepJob {
  public run(): void {
    this.updateWorkingState();

    if (!this.creep.memory.working) {
      // Prefer withdrawing from a link or container right next to the controller (zero-walk upgrading)
      const controller = this.creep.room.controller;
      if (controller) {
        const cache = RoomCache.get(this.creep.room);
        const ctrlLink = cache.links.find(
          l => l.store[RESOURCE_ENERGY] >= 50 && l.pos.inRangeTo(controller.pos, 3)
        );
        if (ctrlLink) {
          if (this.creep.withdraw(ctrlLink, RESOURCE_ENERGY) === ERR_NOT_IN_RANGE) {
            this.moveToTarget(ctrlLink, "#ffaa00");
          }
          return;
        }

        const ctrlContainer = cache.containers.find(
          c => c.store[RESOURCE_ENERGY] >= 50 && c.pos.inRangeTo(controller.pos, 3)
        );
        if (ctrlContainer) {
          if (this.creep.withdraw(ctrlContainer, RESOURCE_ENERGY) === ERR_NOT_IN_RANGE) {
            this.moveToTarget(ctrlContainer, "#ffaa00");
          }
          return;
        }
      }

      this.acquireEnergy(true);
      return;
    }

    if (this.needsEmergencySpawnFill() && this.deliverEnergyToSpawnsAndTowers()) {
      return;
    }

    this.upgradeController();
  }
}
