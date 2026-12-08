import { CreepJob } from "creeps/CreepJob";
import { LinkManager } from "managers/LinkManager";
import { RoomCache } from "utils/RoomCache";

export class Hauler extends CreepJob {
  public run(): void {
    this.updateWorkingState();

    if (!this.creep.memory.working) {
      this.collectEnergy();
      return;
    }

    delete this.creep.memory.targetContainerId;

    if (this.deliverEnergyToSpawnsAndTowers()) {
      return;
    }

    const cache = RoomCache.get(this.creep.room);

    // If a Storage Link + Controller Link network exists, feed Storage Link and retire controller container walks
    let hasLinkNetwork = false;
    if (cache.links.length >= 2) {
      const { controllerLink, storageLink } = LinkManager.classifyLinks(
        cache.links,
        this.creep.room.controller,
        this.creep.room.storage,
        cache.sources
      );
      if (storageLink && controllerLink) {
        hasLinkNetwork = true;
        if (
          controllerLink.store[RESOURCE_ENERGY] < 400 &&
          storageLink.store.getFreeCapacity(RESOURCE_ENERGY) > 0
        ) {
          if (this.creep.transfer(storageLink, RESOURCE_ENERGY) === ERR_NOT_IN_RANGE) {
            this.moveToTarget(storageLink, "#ffffff");
          }
          return;
        }
      }
    }

    const sourceContainerIds = new Set(cache.sourceContainers.map(c => c.id));
    const sinkContainers = cache.containers.filter(
      c => !sourceContainerIds.has(c.id) && c.store.getFreeCapacity(RESOURCE_ENERGY) > 0
    );

    // Keep controller/sink containers stocked before RCL 5 Link network is online
    if (!hasLinkNetwork) {
      const hungrySink = sinkContainers.find(c => c.store[RESOURCE_ENERGY] < 1500);
      if (hungrySink) {
        if (this.creep.transfer(hungrySink, RESOURCE_ENERGY) === ERR_NOT_IN_RANGE) {
          this.moveToTarget(hungrySink, "#ffffff");
        }
        return;
      }
    }

    // Keep Terminal stocked with 10k energy for inter-room balancing once Storage has a healthy buffer
    const terminal = this.creep.room.terminal;
    if (
      terminal &&
      this.creep.room.storage &&
      this.creep.room.storage.store[RESOURCE_ENERGY] > 80000 &&
      terminal.store[RESOURCE_ENERGY] < 10000 &&
      terminal.store.getFreeCapacity(RESOURCE_ENERGY) > 0
    ) {
      if (this.creep.transfer(terminal, RESOURCE_ENERGY) === ERR_NOT_IN_RANGE) {
        this.moveToTarget(terminal, "#ffffff");
      }
      return;
    }

    if (this.creep.room.storage && this.creep.room.storage.store.getFreeCapacity(RESOURCE_ENERGY) > 0) {
      if (this.creep.transfer(this.creep.room.storage, RESOURCE_ENERGY) === ERR_NOT_IN_RANGE) {
        this.moveToTarget(this.creep.room.storage, "#ffffff");
      }
      return;
    }

    if (!hasLinkNetwork && sinkContainers.length > 0) {
      const sinkContainer = this.creep.pos.findClosestByRange(sinkContainers);
      if (sinkContainer && this.creep.transfer(sinkContainer, RESOURCE_ENERGY) === ERR_NOT_IN_RANGE) {
        this.moveToTarget(sinkContainer, "#ffffff");
      }
      return;
    }

    // Early RCL (no Storage or Controller Container yet): act as mobile supply trucks for builders & upgraders
    const myCreeps = cache.myCreeps;
    const hungryBuilders = myCreeps.filter(
      c => c.memory.role === "builder" && c.store.getFreeCapacity(RESOURCE_ENERGY) > 0
    );
    const hungryUpgraders = myCreeps.filter(
      c => c.memory.role === "upgrader" && c.store.getFreeCapacity(RESOURCE_ENERGY) >= 10
    );
    const recipients = hungryBuilders.length > 0 ? hungryBuilders : hungryUpgraders;
    if (recipients.length > 0) {
      const recipient = this.creep.pos.findClosestByRange(recipients);
      if (recipient && this.creep.transfer(recipient, RESOURCE_ENERGY) === ERR_NOT_IN_RANGE) {
        this.moveToTarget(recipient, "#ffffff");
      }
    }
  }

  private collectEnergy(): void {
    const cache = RoomCache.get(this.creep.room);

    // Even if not 100% full yet, hand off to an adjacent hungry builder in stride so builders never stall
    if (
      this.creep.store[RESOURCE_ENERGY] > 0 &&
      this.creep.room.energyAvailable >= this.creep.room.energyCapacityAvailable
    ) {
      const adjBuilder = cache.myCreeps.find(
        c =>
          c.memory.role === "builder" &&
          c.store.getFreeCapacity(RESOURCE_ENERGY) > 0 &&
          this.creep.pos.inRangeTo(c.pos, 1)
      );
      if (adjBuilder) {
        this.creep.transfer(adjBuilder, RESOURCE_ENERGY);
      }
    }

    if (cache.droppedEnergy.length > 0) {
      const worthChasing = cache.droppedEnergy.filter(
        r => r.amount >= 200 || this.creep.pos.inRangeTo(r.pos, 3)
      );
      if (worthChasing.length > 0) {
        let best = worthChasing[0];
        let bestScore = best.amount - this.creep.pos.getRangeTo(best.pos) * 25;
        for (let i = 1; i < worthChasing.length; i++) {
          const r = worthChasing[i];
          const score = r.amount - this.creep.pos.getRangeTo(r.pos) * 25;
          if (score > bestScore) {
            bestScore = score;
            best = r;
          }
        }
        if (this.creep.pickup(best) === ERR_NOT_IN_RANGE) {
          this.moveToTarget(best, "#ffaa00");
        }
        return;
      }
    }

    if (cache.tombstonesWithEnergy.length > 0) {
      const tombstone = this.creep.pos.findClosestByRange(cache.tombstonesWithEnergy);
      if (tombstone) {
        if (this.creep.withdraw(tombstone, RESOURCE_ENERGY) === ERR_NOT_IN_RANGE) {
          this.moveToTarget(tombstone, "#ffaa00");
        }
        return;
      }
    }

    // If Storage Link needs energy and Storage has reserves, pull straight from Storage (1-tile link feed)
    let storageLinkNeedsEnergy = false;
    if (cache.links.length >= 2 && this.creep.room.storage && this.creep.room.storage.store[RESOURCE_ENERGY] > 0) {
      const { controllerLink, storageLink } = LinkManager.classifyLinks(
        cache.links,
        this.creep.room.controller,
        this.creep.room.storage,
        cache.sources
      );
      if (
        storageLink &&
        controllerLink &&
        controllerLink.store[RESOURCE_ENERGY] < 400 &&
        storageLink.store.getFreeCapacity(RESOURCE_ENERGY) > 0
      ) {
        storageLinkNeedsEnergy = true;
      }
    }

    const target = this.pickSourceContainer(cache.sourceContainers);
    if (target && !storageLinkNeedsEnergy) {
      if (this.creep.withdraw(target, RESOURCE_ENERGY) === ERR_NOT_IN_RANGE) {
        this.moveToTarget(target, "#ffaa00");
      }
      return;
    }

    if (
      this.creep.room.storage &&
      this.creep.room.storage.store[RESOURCE_ENERGY] > 0 &&
      (this.creep.room.energyAvailable < this.creep.room.energyCapacityAvailable || storageLinkNeedsEnergy)
    ) {
      if (this.creep.withdraw(this.creep.room.storage, RESOURCE_ENERGY) === ERR_NOT_IN_RANGE) {
        this.moveToTarget(this.creep.room.storage, "#ffaa00");
      }
      return;
    }

    if (target) {
      if (this.creep.withdraw(target, RESOURCE_ENERGY) === ERR_NOT_IN_RANGE) {
        this.moveToTarget(target, "#ffaa00");
      }
    }
  }

  private pickSourceContainer(sourceContainers: StructureContainer[]): StructureContainer | null {
    if (this.creep.memory.targetContainerId) {
      const existing = Game.getObjectById(this.creep.memory.targetContainerId);
      if (existing && existing.store[RESOURCE_ENERGY] >= 50) {
        return existing;
      }
      delete this.creep.memory.targetContainerId;
    }

    const ready = sourceContainers.filter(c => c.store[RESOURCE_ENERGY] >= 50);
    if (ready.length === 0) {
      return null;
    }

    const claimedByOthers = new Set<Id<StructureContainer>>();
    for (const name in Game.creeps) {
      const other = Game.creeps[name];
      if (
        other.name !== this.creep.name &&
        other.memory.role === "hauler" &&
        other.memory.room === this.creep.room.name &&
        !other.memory.working &&
        other.memory.targetContainerId
      ) {
        claimedByOthers.add(other.memory.targetContainerId);
      }
    }

    const unclaimed = ready.filter(c => !claimedByOthers.has(c.id));
    const candidates = unclaimed.length > 0 ? unclaimed : ready;
    candidates.sort((a, b) => b.store[RESOURCE_ENERGY] - a.store[RESOURCE_ENERGY]);

    const chosen = candidates[0];
    this.creep.memory.targetContainerId = chosen.id;
    return chosen;
  }
}
