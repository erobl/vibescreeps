import { CreepJob } from "creeps/CreepJob";

export class RemoteHarvester extends CreepJob {
  public run(): void {
    const targetRoom = this.creep.memory.targetRoom;
    if (!targetRoom) {
      return;
    }

    const homeRoom = Game.rooms[this.creep.memory.room];
    const intel = homeRoom?.memory.remoteRooms?.[targetRoom];

    if (this.creep.room.name !== targetRoom) {
      if (intel && intel.hasHostiles) {
        return;
      }
      const visibleRoom = Game.rooms[targetRoom];
      const dest =
        visibleRoom && visibleRoom.find(FIND_SOURCES).length > 0
          ? visibleRoom.find(FIND_SOURCES)[0].pos
          : new RoomPosition(25, 25, targetRoom);
      this.moveToTarget(dest, "#ffaa00", visibleRoom ? 1 : 20);
      return;
    }

    // Check for hostiles and retreat home if threatened
    const hostiles = this.creep.room.find(FIND_HOSTILE_CREEPS);
    if (intel) {
      intel.hasHostiles = hostiles.length > 0;
    }
    if (hostiles.length > 0) {
      this.moveToTarget(new RoomPosition(25, 25, this.creep.memory.room), "#ff3333", 20);
      return;
    }

    const source = this.getTargetSource();
    if (!source) {
      return;
    }

    // Check for an existing container next to the source
    const containers = source.pos.findInRange<StructureContainer>(FIND_STRUCTURES, 1, {
      filter: (s): s is StructureContainer => s.structureType === STRUCTURE_CONTAINER
    });

    if (containers.length > 0) {
      const container = containers[0];
      if (!this.creep.pos.isEqualTo(container.pos)) {
        this.moveToTarget(container.pos, "#ffaa00", 0, 1);
        return;
      }
      // Self-repair container if damaged and we have energy
      if (container.hits < container.hitsMax * 0.8 && this.creep.store[RESOURCE_ENERGY] > 0) {
        this.creep.repair(container);
        return;
      }
      this.creep.harvest(source);
      return;
    }

    // No container yet: move to source, place a container site at our feet, and build it while mining
    if (!this.creep.pos.inRangeTo(source.pos, 1)) {
      this.moveToTarget(source.pos, "#ffaa00", 1, 1);
      return;
    }

    const sites = source.pos.findInRange(FIND_CONSTRUCTION_SITES, 1, {
      filter: s => s.structureType === STRUCTURE_CONTAINER
    });

    if (sites.length === 0) {
      this.creep.room.createConstructionSite(this.creep.pos.x, this.creep.pos.y, STRUCTURE_CONTAINER);
    } else if (this.creep.store[RESOURCE_ENERGY] > 0 && this.creep.store.getFreeCapacity() === 0) {
      this.creep.build(sites[0]);
      return;
    }

    this.creep.harvest(source);
  }

  private getTargetSource(): Source | null {
    const homeRoom = Game.rooms[this.creep.memory.room];
    const allowedIds = homeRoom?.memory.remoteRooms?.[this.creep.room.name]?.sourceIds;

    if (this.creep.memory.sourceId) {
      const s = Game.getObjectById(this.creep.memory.sourceId);
      if (s && (!allowedIds || allowedIds.includes(s.id))) {
        return s;
      }
      delete this.creep.memory.sourceId;
    }

    let sources = this.creep.room.find(FIND_SOURCES);
    if (allowedIds && allowedIds.length > 0) {
      sources = sources.filter(s => allowedIds.includes(s.id));
    }
    if (sources.length === 0) {
      return null;
    }

    // Pick a source not already claimed by another remoteHarvester in this room
    const claimed = new Set<Id<Source>>();
    for (const name in Game.creeps) {
      const other = Game.creeps[name];
      if (
        other.name !== this.creep.name &&
        other.memory.role === "remoteHarvester" &&
        other.memory.targetRoom === this.creep.room.name &&
        other.memory.sourceId
      ) {
        claimed.add(other.memory.sourceId);
      }
    }

    const chosen = sources.find(s => !claimed.has(s.id)) ?? sources[0];
    this.creep.memory.sourceId = chosen.id;
    return chosen;
  }
}
