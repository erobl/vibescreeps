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
        const ctrlLink = cache.links.find(l => l.pos.inRangeTo(controller.pos, 3));
        if (ctrlLink) {
          if (ctrlLink.store[RESOURCE_ENERGY] > 0) {
            if (this.creep.withdraw(ctrlLink, RESOURCE_ENERGY) === ERR_NOT_IN_RANGE) {
              this.moveToTarget(ctrlLink, "#ffaa00");
            }
            return;
          }
          const hasLinkSupply =
            cache.links.length >= 2 &&
            ((this.creep.room.storage && this.creep.room.storage.store[RESOURCE_ENERGY] >= 1000) ||
              cache.links.some(l => l.id !== ctrlLink.id && l.store[RESOURCE_ENERGY] > 0));
          if (hasLinkSupply) {
            if (!this.creep.pos.inRangeTo(ctrlLink, 1)) {
              this.moveToTarget(ctrlLink, "#ffaa00");
            }
            return;
          }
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
