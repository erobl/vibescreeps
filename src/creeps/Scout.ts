import { CreepJob } from "creeps/CreepJob";

const SCOUT_STALE_TICKS = 5000;

export class Scout extends CreepJob {
  public run(): void {
    const homeRoom = Game.rooms[this.creep.memory.room];
    if (!homeRoom) {
      return;
    }

    if (!homeRoom.memory.remoteRooms) {
      homeRoom.memory.remoteRooms = {};
    }

    // If we are inside our target room, record intel and pick the next target
    if (this.creep.memory.targetRoom && this.creep.room.name === this.creep.memory.targetRoom) {
      this.recordIntel(homeRoom, this.creep.room);
      delete this.creep.memory.targetRoom;
    }

    if (!this.creep.memory.targetRoom) {
      const nextRoom = this.pickNextRoomToScout(homeRoom);
      if (nextRoom) {
        this.creep.memory.targetRoom = nextRoom;
      } else {
        // All exits scouted recently: park near home spawn
        const spawns = homeRoom.find(FIND_MY_SPAWNS);
        if (spawns.length > 0 && !this.creep.pos.inRangeTo(spawns[0].pos, 5)) {
          this.moveToTarget(spawns[0], "#00ffff", 4);
        }
        return;
      }
    }

    const targetCenter = new RoomPosition(25, 25, this.creep.memory.targetRoom);
    this.moveToTarget(targetCenter, "#00ffff", 20);
  }

  private recordIntel(homeRoom: Room, targetRoom: Room): void {
    if (!homeRoom.memory.remoteRooms) {
      homeRoom.memory.remoteRooms = {};
    }

    const sources = targetRoom.find(FIND_SOURCES).length;
    const hostiles = targetRoom.find(FIND_HOSTILE_CREEPS).length > 0;
    const keepers =
      targetRoom.find(FIND_STRUCTURES, { filter: s => s.structureType === STRUCTURE_KEEPER_LAIR }).length > 0;
    const controller = targetRoom.controller;
    const hasController = controller !== undefined;
    const myUsername = homeRoom.controller?.owner?.username;
    const ownedByOther = Boolean(
      controller &&
        ((controller.owner && controller.owner.username !== myUsername) ||
          (controller.reservation && controller.reservation.username !== myUsername))
    );
    const reservationTicks =
      controller && controller.reservation && controller.reservation.username === myUsername
        ? controller.reservation.ticksToEnd
        : 0;

    const existing = homeRoom.memory.remoteRooms[targetRoom.name];
    const disabled = existing?.disabled;
    const enabled = !disabled && hasController && sources > 0 && !keepers && !ownedByOther;

    homeRoom.memory.remoteRooms[targetRoom.name] = {
      disabled,
      enabled,
      hasController,
      hasHostiles: hostiles,
      hasKeepers: keepers,
      lastScouted: Game.time,
      ownedByOther,
      reservationTicks,
      sourceIds: existing?.sourceIds,
      sources
    };
  }

  private pickNextRoomToScout(homeRoom: Room): string | null {
    const exits = Game.map.describeExits(homeRoom.name);
    if (!exits) {
      return null;
    }

    const homeStatus = Game.map.getRoomStatus(homeRoom.name).status;
    const intelMap = homeRoom.memory.remoteRooms ?? {};

    for (const roomName of Object.values(exits)) {
      if (!roomName) {
        continue;
      }
      if (Game.map.getRoomStatus(roomName).status !== homeStatus) {
        continue;
      }
      const intel = intelMap[roomName];
      if (!intel || Game.time - intel.lastScouted > SCOUT_STALE_TICKS) {
        return roomName;
      }
    }

    return null;
  }
}
