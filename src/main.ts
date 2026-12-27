import { LabClusterAnchor, LabPlan } from "managers/LabManager";
import { RoomBasePlan, RoomBuildPreview } from "managers/RoomPlanner";
import { CreepRole } from "creeps/CreepJob";
import { ErrorMapper } from "utils/ErrorMapper";
import { MemHack } from "utils/MemHack";
import { RoomWallPlan } from "managers/WallPlanner";
import { WorldManager } from "managers/WorldManager";

declare global {
  interface Memory {
    uuid: number;
    log: Record<string, unknown>;
    defcon: number;
    roomqueue: string[];
    raidRoom?: string;
    liquidate?: boolean;
    stats: Record<string, any>;
  }

  interface CreepMemory {
    role: CreepRole;
    room: string;
    working: boolean;
    sourceRoom?: string;
    // eslint-disable-next-line camelcase
    source_room?: string;
    sourceId?: Id<Source>;
    targetContainerId?: Id<StructureContainer>;
    targetRoom?: string;
    lastPos?: string;
    stuckTicks?: number;
    repairTargetId?: Id<Structure>;
  }

  interface RemoteRoomIntel {
    sources: number;
    hasController: boolean;
    hasHostiles: boolean;
    hasKeepers: boolean;
    ownedByOther: boolean;
    reservationTicks: number;
    lastScouted: number;
    enabled: boolean;
    disabled?: boolean;
    sourceIds?: Id<Source>[];
  }

  interface RoomMemory {
    defcon: number;
    roomqueue: number[];
    creepAllocation: Record<string, Id<StructureContainer>>;
    containerSource: Record<string, Id<Source>>;
    lowEnergyMode: boolean;
    energyLevel: number;
    energyThreshold: number;
    lastPlannedTick?: number;
    remoteRooms?: Record<string, RemoteRoomIntel>;
    wallPlan?: RoomWallPlan;
    basePlan?: RoomBasePlan;
    buildPreview?: RoomBuildPreview;
    showBuildPreview?: boolean;
    labCluster?: LabClusterAnchor;
    labPlan?: LabPlan;
    energyOverflow?: boolean;
  }

  // Syntax for adding properties to `global` (ex "global.log")
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace NodeJS {
    interface Global {
      log: any;
      expand: (roomName: string) => string;
      buildWalls: (roomName: string, enable?: boolean) => string;
      replanWalls: (roomName: string) => string;
      replanBase: (roomName: string) => string;
      previewBuildings: (roomName: string, enable?: boolean) => string;
      raid: (roomName?: string) => string;
      liquidate: (enable?: boolean) => string;
      assignRemoteSources: (homeRoom: string, remoteRoom: string, sourceIds: Id<Source>[]) => string;
    }
  }
}

global.expand = (roomName: string): string => {
  if (!Memory.roomqueue) {
    Memory.roomqueue = [];
  }
  if (!Memory.roomqueue.includes(roomName)) {
    Memory.roomqueue.push(roomName);
    return `Queued ${roomName} for expansion.`;
  }
  return `${roomName} is already in Memory.roomqueue.`;
};

global.buildWalls = (roomName: string, enable = true): string => {
  const room = Game.rooms[roomName];
  if (!room || !room.memory.wallPlan) {
    return `No wallPlan found for ${roomName}.`;
  }
  room.memory.wallPlan.buildEnabled = enable;
  return `${roomName} wall building ${enable ? "ENABLED" : "DISABLED"} (${room.memory.wallPlan.tiles.length} tiles).`;
};

global.replanWalls = (roomName: string): string => {
  const room = Game.rooms[roomName];
  if (!room) {
    return `Room ${roomName} not visible.`;
  }
  delete room.memory.wallPlan;
  return `Cleared wallPlan for ${roomName}; it will recompute on the next tick.`;
};

global.previewBuildings = (roomName: string, enable = true): string => {
  const room = Game.rooms[roomName];
  if (!room) {
    return `Room ${roomName} not visible.`;
  }
  room.memory.showBuildPreview = enable;
  return `${roomName} building preview ${enable ? "ENABLED" : "DISABLED"}.`;
};

global.raid = (roomName?: string): string => {
  if (!roomName) {
    delete Memory.raidRoom;
    return "Cleared active raid target.";
  }
  Memory.raidRoom = roomName;
  return `Raid target set to ${roomName}. Closest RCL 3+ colony will dispatch a raider.`;
};

global.assignRemoteSources = (homeRoom: string, remoteRoom: string, sourceIds: Id<Source>[]): string => {
  const room = Game.rooms[homeRoom];
  if (!room) {
    return `Home room ${homeRoom} not visible.`;
  }
  if (!room.memory.remoteRooms) {
    room.memory.remoteRooms = {};
  }
  const existing = room.memory.remoteRooms[remoteRoom];
  room.memory.remoteRooms[remoteRoom] = existing
    ? { ...existing, enabled: sourceIds.length > 0, sourceIds }
    : {
        enabled: sourceIds.length > 0,
        hasController: true,
        hasHostiles: false,
        hasKeepers: false,
        lastScouted: Game.time,
        ownedByOther: false,
        reservationTicks: 0,
        sourceIds,
        sources: sourceIds.length
      };
  return `${homeRoom} assigned ${sourceIds.length} source(s) in ${remoteRoom}.`;
};

global.liquidate = (enable = true): string => {
  Memory.liquidate = enable;
  return enable
    ? "Terminal liquidation ENABLED: selling all minerals, compounds, and surplus energy for credits."
    : "Terminal liquidation DISABLED.";
};

global.replanBase = (roomName: string): string => {
  const mem = Memory.rooms?.[roomName];
  if (!mem) {
    return `No room memory found for ${roomName}.`;
  }
  delete mem.basePlan;
  delete mem.labCluster;
  delete mem.buildPreview;
  delete mem.lastPlannedTick;
  return `Cleared basePlan & labCluster for ${roomName}; it will recompute on the next tick.`;
};

// When compiling TS to JS and bundling with rollup, the line numbers and file names in error messages change
// This utility uses source maps to get the line numbers and file names of the original, TS source code
export const loop = ErrorMapper.wrapLoop(() => {
  MemHack.pretick();
  const worldManager = new WorldManager();
  worldManager.run();
});
