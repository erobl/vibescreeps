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
        const visibleRoom = Game.rooms[targetRoom];
        const dest =
          visibleRoom && visibleRoom.find(FIND_SOURCES).length > 0
            ? visibleRoom.find(FIND_SOURCES)[0].pos
            : new RoomPosition(25, 25, targetRoom);
        this.moveToTarget(dest, "#ffaa00", visibleRoom ? 3 : 20);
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
      const allowedIds = intel?.sourceIds;
      const allowedSources =
        allowedIds && allowedIds.length > 0
          ? cache.sources.filter(s => allowedIds.includes(s.id))
          : cache.sources;
      const allowedContainers =
        allowedIds && allowedIds.length > 0
          ? cache.containers.filter(c => allowedSources.some(s => s.pos.inRangeTo(c.pos, 2)))
          : cache.containers;
      const allowedDropped =
        allowedIds && allowedIds.length > 0
          ? cache.droppedEnergy.filter(r => allowedSources.some(s => s.pos.inRangeTo(r.pos, 3)))
          : cache.droppedEnergy;

      // 1. Pick up significant dropped piles (prefer largest pile, stay inside remote room)
      const worthDropped = allowedDropped.filter(
        r => r.amount >= 150 || this.creep.pos.inRangeTo(r.pos, 3)
      );
      if (worthDropped.length > 0) {
        worthDropped.sort((a, b) => b.amount - a.amount);
        if (this.creep.pickup(worthDropped[0]) === ERR_NOT_IN_RANGE) {
          this.moveToTarget(worthDropped[0], "#ffaa00", 1, 1);
        }
        return;
      }

      // 2. Spread across remote containers (prefer fullest unclaimed container so haulers don't dogpile one source)
      const container = this.pickRemoteContainer(allowedContainers);
      if (container) {
        if (this.creep.withdraw(container, RESOURCE_ENERGY) === ERR_NOT_IN_RANGE) {
          this.moveToTarget(container, "#ffaa00", 1, 1);
        }
        return;
      }

      // If we're already >= 65% full and no container nearby is ready, head home instead of crossing a maze for scraps
      if (this.creep.store[RESOURCE_ENERGY] >= this.creep.store.getCapacity() * 0.65) {
        this.creep.memory.working = true;
        delete this.creep.memory.targetContainerId;
        return;
      }

      // 3. No energy ready yet: spread evenly across assigned remote sources and stay off room edge
      const waitTarget = this.pickStagingSource(allowedSources, targetRoom);
      if (!this.creep.pos.inRangeTo(waitTarget, 3) || this.isOnRoomEdge()) {
        this.moveToTarget(waitTarget, "#ffaa00", 3, 1);
      }
      return;
    }

    delete this.creep.memory.targetContainerId;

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
        this.moveToTarget(this.creep.room.storage, "#ffffff", 1, 1);
      }
      return;
    }

    this.deliverEnergyToSpawnsAndTowers();
  }

  private pickRemoteContainer(containers: StructureContainer[]): StructureContainer | null {
    if (this.creep.memory.targetContainerId) {
      const existing = Game.getObjectById(this.creep.memory.targetContainerId);
      if (
        existing &&
        existing.room.name === this.creep.room.name &&
        (existing.store[RESOURCE_ENERGY] >= 150 ||
          (existing.store[RESOURCE_ENERGY] >= 50 && this.creep.pos.inRangeTo(existing.pos, 4)))
      ) {
        return existing;
      }
      delete this.creep.memory.targetContainerId;
    }

    const ready = containers.filter(
      c => c.store[RESOURCE_ENERGY] >= 150 || (c.store[RESOURCE_ENERGY] >= 50 && this.creep.pos.inRangeTo(c.pos, 4))
    );
    if (ready.length === 0) {
      return null;
    }

    const claimedCounts = new Map<Id<StructureContainer>, number>();
    for (const c of ready) {
      claimedCounts.set(c.id, 0);
    }
    for (const name in Game.creeps) {
      const other = Game.creeps[name];
      if (
        other.name !== this.creep.name &&
        other.memory.role === "remoteHauler" &&
        other.memory.targetRoom === this.creep.room.name &&
        !other.memory.working &&
        other.memory.targetContainerId &&
        claimedCounts.has(other.memory.targetContainerId)
      ) {
        claimedCounts.set(other.memory.targetContainerId, (claimedCounts.get(other.memory.targetContainerId) ?? 0) + 1);
      }
    }

    ready.sort((a, b) => {
      const ca = claimedCounts.get(a.id) ?? 0;
      const cb = claimedCounts.get(b.id) ?? 0;
      if (ca !== cb) {
        return ca - cb;
      }
      return b.store[RESOURCE_ENERGY] - a.store[RESOURCE_ENERGY];
    });

    const chosen = ready[0];
    this.creep.memory.targetContainerId = chosen.id;
    return chosen;
  }

  private pickStagingSource(sources: Source[], targetRoom: string): RoomPosition {
    if (sources.length === 0) {
      return new RoomPosition(25, 25, targetRoom);
    }
    if (sources.length === 1) {
      return sources[0].pos;
    }
    // Deterministic hash by creep name so haulers split evenly across all sources in 2-source remotes
    let hash = 0;
    for (let i = 0; i < this.creep.name.length; i++) {
      hash = (hash * 31 + this.creep.name.charCodeAt(i)) % 100000;
    }
    return sources[hash % sources.length].pos;
  }

  private isOnRoomEdge(): boolean {
    const { x, y } = this.creep.pos;
    return x === 0 || x === 49 || y === 0 || y === 49;
  }
}
