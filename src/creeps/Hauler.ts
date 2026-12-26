import { CreepJob } from "creeps/CreepJob";
import { LinkManager } from "managers/LinkManager";
import { RoomCache } from "utils/RoomCache";

export class Hauler extends CreepJob {
  public run(): void {
    // If carrying any non-energy mineral (for/from Labs), finish delivering it immediately
    const carriedMineral = this.getCarriedMineral();
    if (carriedMineral) {
      this.deliverMineral(carriedMineral);
      return;
    }

    this.updateWorkingState();

    if (!this.creep.memory.working) {
      if (this.creep.store.getUsedCapacity() === 0 && this.tryLabLogistics()) {
        return;
      }
      this.collectEnergy();
      return;
    }

    delete this.creep.memory.targetContainerId;

    const cache = RoomCache.get(this.creep.room);

    // Classify link network once so we can feed Storage Link immediately when right next to it
    let hasLinkNetwork = false;
    let urgentStorageLink: StructureLink | null = null;
    if (cache.links.length >= 2) {
      const { controllerLink, sourceLinks, storageLink } = LinkManager.classifyLinks(
        cache.links,
        this.creep.room.controller,
        this.creep.room.storage,
        cache.sources
      );
      if (storageLink && controllerLink) {
        hasLinkNetwork = true;
        const sourceLinkCanFeed = sourceLinks.some(l => l.store[RESOURCE_ENERGY] >= 400);
        if (
          !sourceLinkCanFeed &&
          controllerLink.store[RESOURCE_ENERGY] < 400 &&
          storageLink.store.getFreeCapacity(RESOURCE_ENERGY) > 0
        ) {
          urgentStorageLink = storageLink;
        }
      }
    }

    // If we just pulled from Storage (or are right next to Storage Link) and spawns/towers aren't in emergency,
    // top off Storage Link immediately before walking away to fill extensions.
    const criticalTower = cache.towers.some(t => t.store[RESOURCE_ENERGY] < 400);
    if (
      urgentStorageLink &&
      !criticalTower &&
      this.creep.room.energyAvailable >= 300 &&
      this.creep.pos.inRangeTo(urgentStorageLink.pos, 4)
    ) {
      if (this.creep.transfer(urgentStorageLink, RESOURCE_ENERGY) === ERR_NOT_IN_RANGE) {
        this.moveToTarget(urgentStorageLink, "#ffffff");
      }
      return;
    }

    if (this.deliverEnergyToSpawnsAndTowers()) {
      return;
    }

    if (urgentStorageLink) {
      if (this.creep.transfer(urgentStorageLink, RESOURCE_ENERGY) === ERR_NOT_IN_RANGE) {
        this.moveToTarget(urgentStorageLink, "#ffffff");
      }
      return;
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

    // Keep Terminal stocked with energy for mineral sharing/trading (or full liquidation when Memory.liquidate is true)
    const terminal = this.creep.room.terminal;
    const isLiquidating = typeof Memory !== "undefined" && Boolean(Memory.liquidate);
    const storageEnergy = this.creep.room.storage ? this.creep.room.storage.store[RESOURCE_ENERGY] : 0;
    const terminalTargetEnergy = isLiquidating ? 50000 : 10000;
    const minStorageForTerminal = isLiquidating ? 0 : 30000;
    if (
      terminal &&
      this.creep.room.storage &&
      storageEnergy > minStorageForTerminal &&
      terminal.store[RESOURCE_ENERGY] < terminalTargetEnergy &&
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

    // Classify links first: if Storage Link needs energy for Controller Link and Storage has energy,
    // pull directly from Storage immediately instead of chasing dropped energy across the room.
    let storageLinkNeedsEnergy = false;
    if (cache.links.length >= 2) {
      const { controllerLink, sourceLinks, storageLink } = LinkManager.classifyLinks(
        cache.links,
        this.creep.room.controller,
        this.creep.room.storage,
        cache.sources
      );
      const sourceLinkCanFeed = sourceLinks.some(l => l.store[RESOURCE_ENERGY] >= 400);
      const storage = this.creep.room.storage;
      const nearStorage = storage !== undefined && this.creep.pos.inRangeTo(storage.pos, 10);
      const anotherHaulerNearStorage =
        !nearStorage &&
        storage !== undefined &&
        cache.myCreeps.some(
          c => c.id !== this.creep.id && c.memory.role === "hauler" && c.pos.inRangeTo(storage.pos, 10)
        );
      if (
        storageLink &&
        controllerLink &&
        !sourceLinkCanFeed &&
        storage &&
        storage.store[RESOURCE_ENERGY] >= 1000 &&
        controllerLink.store[RESOURCE_ENERGY] < 400 &&
        storageLink.store.getFreeCapacity(RESOURCE_ENERGY) > 0 &&
        !anotherHaulerNearStorage
      ) {
        storageLinkNeedsEnergy = true;
        if (this.creep.withdraw(storage, RESOURCE_ENERGY) === ERR_NOT_IN_RANGE) {
          this.moveToTarget(storage, "#ffaa00");
        }
        return;
      }

      if (
        sourceLinks.length > 0 &&
        storageLink &&
        storageLink.store[RESOURCE_ENERGY] >= 400 &&
        (!controllerLink || controllerLink.store[RESOURCE_ENERGY] >= 700) &&
        !storageLinkNeedsEnergy
      ) {
        if (this.creep.withdraw(storageLink, RESOURCE_ENERGY) === ERR_NOT_IN_RANGE) {
          this.moveToTarget(storageLink, "#ffaa00");
        }
        return;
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

    if (cache.ruinsWithEnergy.length > 0) {
      const ruin = this.creep.pos.findClosestByRange(cache.ruinsWithEnergy);
      if (ruin) {
        if (this.creep.withdraw(ruin, RESOURCE_ENERGY) === ERR_NOT_IN_RANGE) {
          this.moveToTarget(ruin, "#ffaa00");
        }
        return;
      }
    }

    const sourceContainerIds = new Set(cache.sourceContainers.map(c => c.id));
    const hasLinkNetwork = cache.links.length >= 2;
    const hungryCtrlContainer =
      !hasLinkNetwork &&
      this.creep.room.storage !== undefined &&
      this.creep.room.storage.store[RESOURCE_ENERGY] >= 25000 &&
      cache.containers.some(c => !sourceContainerIds.has(c.id) && c.store[RESOURCE_ENERGY] < 1500);
    const hasOverflowingSourceContainer = cache.sourceContainers.some(c => c.store[RESOURCE_ENERGY] >= 1600);

    // When sitting on a large Storage reserve (>= 100k) and the Controller Container is hungry,
    // shuttle directly from Storage so upgraders burn surplus at full speed instead of waiting on distant containers.
    if (
      hungryCtrlContainer &&
      !hasOverflowingSourceContainer &&
      this.creep.room.storage &&
      this.creep.room.storage.store[RESOURCE_ENERGY] >= 100000
    ) {
      if (this.creep.withdraw(this.creep.room.storage, RESOURCE_ENERGY) === ERR_NOT_IN_RANGE) {
        this.moveToTarget(this.creep.room.storage, "#ffaa00");
      }
      return;
    }

    const target = this.pickSourceContainer(cache.sourceContainers);
    if (target && !storageLinkNeedsEnergy) {
      if (this.creep.withdraw(target, RESOURCE_ENERGY) === ERR_NOT_IN_RANGE) {
        this.moveToTarget(target, "#ffaa00");
      }
      return;
    }

    const liquidateNeedsEnergy = Boolean(
      typeof Memory !== "undefined" &&
      Memory.liquidate &&
      this.creep.room.terminal &&
      this.creep.room.terminal.store[RESOURCE_ENERGY] < 50000 &&
      this.creep.room.terminal.store.getFreeCapacity(RESOURCE_ENERGY) > 0
    );
    if (
      this.creep.room.storage &&
      this.creep.room.storage.store[RESOURCE_ENERGY] > 0 &&
      (this.creep.room.energyAvailable < this.creep.room.energyCapacityAvailable ||
        cache.towersNeedingEnergy.length > 0 ||
        storageLinkNeedsEnergy ||
        hungryCtrlContainer ||
        liquidateNeedsEnergy)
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

  private getCarriedMineral(): ResourceConstant | null {
    for (const resourceType in this.creep.store) {
      const res = resourceType as ResourceConstant;
      if (res !== RESOURCE_ENERGY && (this.creep.store[res] ?? 0) > 0) {
        return res;
      }
    }
    return null;
  }

  private deliverMineral(mineral: ResourceConstant): void {
    const plan = this.creep.room.memory.labPlan;
    if (plan && plan.inputLab1Id && plan.inputLab2Id) {
      if (mineral === plan.input1) {
        const lab1 = Game.getObjectById(plan.inputLab1Id);
        if (
          lab1 &&
          (!lab1.mineralType || lab1.mineralType === mineral) &&
          (lab1.store[mineral] ?? 0) < 2000 &&
          lab1.store.getFreeCapacity(mineral) > 0
        ) {
          if (this.creep.transfer(lab1, mineral) === ERR_NOT_IN_RANGE) {
            this.moveToTarget(lab1, "#00e5ff");
          }
          return;
        }
      } else if (mineral === plan.input2) {
        const lab2 = Game.getObjectById(plan.inputLab2Id);
        if (
          lab2 &&
          (!lab2.mineralType || lab2.mineralType === mineral) &&
          (lab2.store[mineral] ?? 0) < 2000 &&
          lab2.store.getFreeCapacity(mineral) > 0
        ) {
          if (this.creep.transfer(lab2, mineral) === ERR_NOT_IN_RANGE) {
            this.moveToTarget(lab2, "#00e5ff");
          }
          return;
        }
      }
    }

    const terminal = this.creep.room.terminal;
    const storage = this.creep.room.storage;
    const dest =
      terminal && terminal.store.getFreeCapacity(mineral) > 0
        ? terminal
        : storage && storage.store.getFreeCapacity(mineral) > 0
          ? storage
          : null;
    if (dest) {
      if (this.creep.transfer(dest, mineral) === ERR_NOT_IN_RANGE) {
        this.moveToTarget(dest, "#00e5ff");
      }
    }
  }

  private tryLabLogistics(): boolean {
    const plan = this.creep.room.memory.labPlan;
    if (!plan || !plan.inputLab1Id || !plan.inputLab2Id) {
      return false;
    }

    // Never starve spawns/extensions or leave huge dropped energy piles unattended
    if (this.creep.room.energyAvailable < this.creep.room.energyCapacityAvailable) {
      return false;
    }
    const cache = RoomCache.get(this.creep.room);
    if (cache.droppedEnergy.some(r => r.amount >= 500)) {
      return false;
    }

    // Designate only the first hauler in the room for lab chores if multiple haulers exist
    const haulers = cache.myCreeps.filter(c => c.memory.role === "hauler");
    if (haulers.length > 1) {
      haulers.sort((a, b) => a.name.localeCompare(b.name));
      if (haulers[0].name !== this.creep.name) {
        return false;
      }
    }

    const labs = cache.myStructures.filter(
      (s): s is StructureLab => s.structureType === STRUCTURE_LAB
    );
    const inputLab1 = labs.find(l => l.id === plan.inputLab1Id);
    const inputLab2 = labs.find(l => l.id === plan.inputLab2Id);
    if (!inputLab1 || !inputLab2) {
      return false;
    }

    // 1. Clear mismatched minerals from input labs
    if (inputLab1.mineralType && inputLab1.mineralType !== plan.input1 && (inputLab1.store[inputLab1.mineralType] ?? 0) > 0) {
      if (this.creep.withdraw(inputLab1, inputLab1.mineralType) === ERR_NOT_IN_RANGE) {
        this.moveToTarget(inputLab1, "#00e5ff");
      }
      return true;
    }
    if (inputLab2.mineralType && inputLab2.mineralType !== plan.input2 && (inputLab2.store[inputLab2.mineralType] ?? 0) > 0) {
      if (this.creep.withdraw(inputLab2, inputLab2.mineralType) === ERR_NOT_IN_RANGE) {
        this.moveToTarget(inputLab2, "#00e5ff");
      }
      return true;
    }

    // 2. Unload output labs holding >= 200 finished compounds (or any wrong mineral)
    for (const lab of labs) {
      if (lab.id === inputLab1.id || lab.id === inputLab2.id) {
        continue;
      }
      if (!lab.mineralType) {
        continue;
      }
      const amt = lab.store[lab.mineralType] ?? 0;
      if (amt >= 200 || (lab.mineralType !== plan.output && amt > 0)) {
        if (this.creep.withdraw(lab, lab.mineralType) === ERR_NOT_IN_RANGE) {
          this.moveToTarget(lab, "#00e5ff");
        }
        return true;
      }
    }

    // 3. Load input labs from Terminal or Storage when below 1,000
    const terminal = this.creep.room.terminal;
    const storage = this.creep.room.storage;
    const tryLoadInput = (lab: StructureLab, reagent: ResourceConstant): boolean => {
      if (lab.mineralType && lab.mineralType !== reagent) {
        return false;
      }
      const current = lab.store[reagent] ?? 0;
      if (current >= 1000) {
        return false;
      }
      const source =
        terminal && (terminal.store[reagent] ?? 0) >= 100
          ? terminal
          : storage && (storage.store[reagent] ?? 0) >= 100
            ? storage
            : null;
      if (!source) {
        return false;
      }
      const needed = Math.min(this.creep.store.getFreeCapacity(), 2000 - current, source.store[reagent] ?? 0);
      if (needed <= 0) {
        return false;
      }
      if (this.creep.withdraw(source, reagent, needed) === ERR_NOT_IN_RANGE) {
        this.moveToTarget(source, "#00e5ff");
      }
      return true;
    };

    if (tryLoadInput(inputLab1, plan.input1)) {
      return true;
    }
    return tryLoadInput(inputLab2, plan.input2);
  }
}
