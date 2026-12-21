import { CreepJob } from "creeps/CreepJob";
import { RoomCache } from "utils/RoomCache";

export class Upgrader extends CreepJob {
  public run(): void {
    this.updateWorkingState();

    const controller = this.creep.room.controller;
    const cache = RoomCache.get(this.creep.room);
    const ctrlLink = controller ? cache.links.find(l => l.pos.inRangeTo(controller.pos, 3)) : undefined;
    const ctrlContainer = controller
      ? cache.containers.find(c => c.pos.inRangeTo(controller.pos, 3))
      : undefined;
    const energyAnchor = ctrlLink ?? ctrlContainer;

    if (!this.creep.memory.working) {
      // Prefer withdrawing from a link or container right next to the controller (zero-walk upgrading)
      if (controller) {
        if (ctrlLink) {
          if (ctrlLink.store[RESOURCE_ENERGY] > 0) {
            if (this.creep.withdraw(ctrlLink, RESOURCE_ENERGY) === ERR_NOT_IN_RANGE) {
              const spot = this.pickUpgradeParkSpot(controller, ctrlLink);
              this.moveToTarget(spot ?? ctrlLink, "#ffaa00", spot ? 0 : 1);
            }
            return;
          }
          const hasLinkSupply =
            cache.links.length >= 2 &&
            ((this.creep.room.storage && this.creep.room.storage.store[RESOURCE_ENERGY] >= 1000) ||
              cache.links.some(l => l.id !== ctrlLink.id && l.store[RESOURCE_ENERGY] > 0));
          if (hasLinkSupply) {
            this.repositionToParkSpot(controller, ctrlLink);
            return;
          }
        }

        if (ctrlContainer && ctrlContainer.store[RESOURCE_ENERGY] >= 50) {
          if (this.creep.withdraw(ctrlContainer, RESOURCE_ENERGY) === ERR_NOT_IN_RANGE) {
            const spot = this.pickUpgradeParkSpot(controller, ctrlContainer);
            this.moveToTarget(spot ?? ctrlContainer, "#ffaa00", spot ? 0 : 1);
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

    if (!controller) {
      return;
    }

    // Automatically clear any existing sign on owned room controllers
    if (controller.sign && controller.sign.text && typeof this.creep.signController === "function") {
      if (this.creep.pos.inRangeTo(controller.pos, 1)) {
        this.creep.signController(controller, "");
      } else {
        const closestUpgrader = controller.pos.findClosestByRange(
          cache.myCreeps.filter(c => c.memory.role === "upgrader")
        );
        if (!closestUpgrader || closestUpgrader.id === this.creep.id) {
          this.creep.upgradeController(controller);
          this.moveToTarget(controller, "#ffffff", 1);
          return;
        }
      }
    }

    const res = this.creep.upgradeController(controller);
    if (res === ERR_NOT_IN_RANGE) {
      const spot = this.pickUpgradeParkSpot(controller, energyAnchor);
      this.moveToTarget(spot ?? controller, "#ffffff", spot ? 0 : 3);
      return;
    }

    // Even while upgrading in range, step off roads / into a tucked-in zero-walk tile on the same tick
    this.repositionToParkSpot(controller, energyAnchor);
  }

  private repositionToParkSpot(
    controller: StructureController,
    energyAnchor: StructureLink | StructureContainer | undefined
  ): void {
    if (typeof this.creep.room.getTerrain !== "function" || typeof this.creep.room.lookForAt !== "function") {
      if (energyAnchor && !this.creep.pos.inRangeTo(energyAnchor.pos, 1)) {
        this.moveToTarget(energyAnchor, "#ffaa00");
      }
      return;
    }

    const onRoad = this.creep.room
      .lookForAt(LOOK_STRUCTURES, this.creep.pos.x, this.creep.pos.y)
      .some(s => s.structureType === STRUCTURE_ROAD);
    const inAnchorRange = !energyAnchor || this.creep.pos.inRangeTo(energyAnchor.pos, 1);
    const inCtrlRange = this.creep.pos.inRangeTo(controller.pos, 3);

    // Already parked off-road in zero-walk position: stay put to save CPU and avoid jitter
    if (!onRoad && inAnchorRange && inCtrlRange) {
      return;
    }

    const spot = this.pickUpgradeParkSpot(controller, energyAnchor);
    if (spot && !this.creep.pos.isEqualTo(spot)) {
      this.moveToTarget(spot, "#ffffff", 0);
    }
  }

  private pickUpgradeParkSpot(
    controller: StructureController,
    energyAnchor: StructureLink | StructureContainer | undefined
  ): RoomPosition | null {
    if (typeof this.creep.room.getTerrain !== "function" || typeof this.creep.room.lookForAt !== "function") {
      return null;
    }

    const terrain = this.creep.room.getTerrain();
    const center = energyAnchor ? energyAnchor.pos : controller.pos;
    const radius = energyAnchor ? 1 : 3;

    let bestPos: RoomPosition | null = null;
    let bestScore = Number.MAX_SAFE_INTEGER;

    for (let dx = -radius; dx <= radius; dx++) {
      for (let dy = -radius; dy <= radius; dy++) {
        if (dx === 0 && dy === 0) {
          continue;
        }
        const x = center.x + dx;
        const y = center.y + dy;
        if (x <= 1 || x >= 48 || y <= 1 || y >= 48) {
          continue;
        }
        if (terrain.get(x, y) === TERRAIN_MASK_WALL) {
          continue;
        }
        if (!controller.pos.inRangeTo(x, y, 3)) {
          continue;
        }

        const structs = this.creep.room.lookForAt(LOOK_STRUCTURES, x, y);
        let blocked = false;
        let hasRoad = false;
        for (const s of structs) {
          if (s.structureType === STRUCTURE_ROAD) {
            hasRoad = true;
          } else if (s.structureType !== STRUCTURE_CONTAINER && s.structureType !== STRUCTURE_RAMPART) {
            blocked = true;
            break;
          }
        }
        if (blocked) {
          continue;
        }

        const creepsHere = this.creep.room.lookForAt(LOOK_CREEPS, x, y);
        if (creepsHere.some(c => c.id !== this.creep.id)) {
          continue;
        }

        // Prefer off-road tiles and tucked-in pockets (fewer open neighbors) so corridors stay clear
        let openNeighbors = 0;
        for (let nx = -1; nx <= 1; nx++) {
          for (let ny = -1; ny <= 1; ny++) {
            if ((nx !== 0 || ny !== 0) && terrain.get(x + nx, y + ny) !== TERRAIN_MASK_WALL) {
              openNeighbors += 1;
            }
          }
        }

        const dist = this.creep.pos.getRangeTo(x, y);
        const score = (hasRoad ? 100 : 0) + openNeighbors * 4 + dist;
        if (score < bestScore) {
          bestScore = score;
          bestPos = new RoomPosition(x, y, this.creep.room.name);
        }
      }
    }

    return bestPos;
  }
}
