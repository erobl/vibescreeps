import { RoomCache } from "utils/RoomCache";

export type CreepRole =
  | "harvester"
  | "hauler"
  | "upgrader"
  | "builder"
  | "defender"
  | "mineralHarvester"
  | "scout"
  | "reserver"
  | "remoteHarvester"
  | "remoteHauler"
  | "claimer"
  | "pioneer";

export abstract class CreepJob {
  public creep: Creep;
  public sourceRoom: Room | undefined;

  public constructor(creep: Creep) {
    this.creep = creep;
    const sourceRoomName = creep.memory.sourceRoom ?? creep.memory.source_room;
    this.sourceRoom = sourceRoomName ? Game.rooms[sourceRoomName] : undefined;
  }

  public abstract run(): void;

  /**
   * Moves toward a target with lightweight stuck detection:
   * reuses cached paths for 10 ticks normally, and immediately re-paths around creeps if stuck for 2+ ticks.
   */
  protected moveToTarget(
    target: RoomPosition | { pos: RoomPosition },
    _color = "#ffffff",
    range = 1,
    maxRooms?: number
  ): void {
    void _color;
    if (this.creep.fatigue > 0) {
      return;
    }

    const posKey = `${this.creep.pos.x},${this.creep.pos.y}`;
    if (this.creep.memory.lastPos === posKey) {
      this.creep.memory.stuckTicks = (this.creep.memory.stuckTicks ?? 0) + 1;
    } else {
      this.creep.memory.stuckTicks = 0;
      this.creep.memory.lastPos = posKey;
    }

    const targetPos = target instanceof RoomPosition ? target : target.pos;
    const isCrossRoom = targetPos.roomName !== this.creep.room.name;
    const stuckTicks = this.creep.memory.stuckTicks ?? 0;
    const shouldRepath = stuckTicks >= 2 && stuckTicks % 2 === 0;
    const opts: MoveToOpts = {
      ignoreCreeps: !shouldRepath,
      maxOps: isCrossRoom ? 8000 : 4000,
      range,
      reusePath: shouldRepath ? 5 : 20
    };
    if (maxRooms !== undefined) {
      opts.maxRooms = maxRooms;
    }
    this.creep.moveTo(target, opts);
  }

  /**
   * Standard Screeps state toggle: switch to working when full, and stop working when empty.
   */
  protected updateWorkingState(): void {
    if (this.creep.memory.working && this.creep.store[RESOURCE_ENERGY] === 0) {
      this.creep.memory.working = false;
    } else if (!this.creep.memory.working && this.creep.store.getFreeCapacity() === 0) {
      this.creep.memory.working = true;
    }
  }

  /**
   * Collects energy from dropped piles, tombstones, storage, or containers using per-tick cached room lists.
   * Optionally falls back to harvesting a source directly (useful at RCL 1 before containers/haulers exist).
   */
  protected acquireEnergy(allowHarvest: boolean): void {
    const cache = RoomCache.get(this.creep.room);

    // 1. Pick up significant dropped energy (ignore tiny distant puddles that cause room-wide U-turns)
    if (cache.droppedEnergy.length > 0) {
      const worthChasing = cache.droppedEnergy.filter(
        r => r.amount >= 150 || this.creep.pos.inRangeTo(r.pos, 3)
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

    // 2. Withdraw from tombstones with energy
    if (cache.tombstonesWithEnergy.length > 0) {
      const tombstone = this.creep.pos.findClosestByRange(cache.tombstonesWithEnergy);
      if (tombstone) {
        if (this.creep.withdraw(tombstone, RESOURCE_ENERGY) === ERR_NOT_IN_RANGE) {
          this.moveToTarget(tombstone, "#ffaa00");
        }
        return;
      }
    }

    // 3. Withdraw from storage or containers with energy
    if (cache.energyStructures.length > 0) {
      const energyStructure = this.creep.pos.findClosestByRange(cache.energyStructures);
      if (energyStructure) {
        if (this.creep.withdraw(energyStructure, RESOURCE_ENERGY) === ERR_NOT_IN_RANGE) {
          this.moveToTarget(energyStructure, "#ffaa00");
        }
        return;
      }
    }

    // 4. Fallback: harvest directly from a source
    if (allowHarvest) {
      this.harvestClosestSource();
    }
  }

  /**
   * Harvests from the creep's assigned source (if set and active) or the closest active source.
   */
  protected harvestClosestSource(): void {
    let source: Source | null = null;
    if (this.creep.memory.sourceId) {
      const assigned = Game.getObjectById(this.creep.memory.sourceId);
      if (assigned && assigned.energy > 0) {
        source = assigned;
      }
    }

    if (!source) {
      const cache = RoomCache.get(this.creep.room);
      source = this.creep.pos.findClosestByRange(cache.activeSources);
    }

    if (source) {
      if (this.creep.harvest(source) === ERR_NOT_IN_RANGE) {
        this.moveToTarget(source, "#ffaa00");
      }
    }
  }

  /**
   * Delivers energy to the closest spawn, extension, or tower needing energy.
   * Returns true if a delivery target was found.
   */
  protected deliverEnergyToSpawnsAndTowers(): boolean {
    const cache = RoomCache.get(this.creep.room);

    if (cache.spawnOrExtNeedingEnergy.length > 0) {
      const spawnOrExt = this.creep.pos.findClosestByRange(cache.spawnOrExtNeedingEnergy);
      if (spawnOrExt) {
        if (this.creep.transfer(spawnOrExt, RESOURCE_ENERGY) === ERR_NOT_IN_RANGE) {
          this.moveToTarget(spawnOrExt, "#ffffff");
        }
        return true;
      }
    }

    if (cache.towersNeedingEnergy.length > 0) {
      const tower = this.creep.pos.findClosestByRange(cache.towersNeedingEnergy);
      if (tower) {
        if (this.creep.transfer(tower, RESOURCE_ENERGY) === ERR_NOT_IN_RANGE) {
          this.moveToTarget(tower, "#ffffff");
        }
        return true;
      }
    }

    return false;
  }

  /**
   * Returns true if the room's core energy chain (harvesters/haulers) is degraded and Spawn/Extensions need emergency energy.
   */
  protected needsEmergencySpawnFill(): boolean {
    if (this.creep.room.energyAvailable >= Math.min(600, this.creep.room.energyCapacityAvailable)) {
      return false;
    }
    const cache = RoomCache.get(this.creep.room);
    if (cache.sourceContainers.length > 0 && !cache.hasHaulers) {
      return true;
    }
    let harvesters = 0;
    for (const name in Game.creeps) {
      const c = Game.creeps[name];
      if (c.memory && c.memory.room === this.creep.room.name && c.memory.role === "harvester") {
        harvesters += 1;
      }
    }
    return harvesters < cache.sources.length;
  }

  /**
   * Upgrades the room controller.
   */
  protected upgradeController(): void {
    const controller = this.creep.room.controller;
    if (!controller) {
      return;
    }
    if (this.creep.upgradeController(controller) === ERR_NOT_IN_RANGE) {
      this.moveToTarget(controller, "#ffffff", 3);
    }
  }
}
