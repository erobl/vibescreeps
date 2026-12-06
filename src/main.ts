import { CreepRole } from "creeps/CreepJob";
import { ErrorMapper } from "utils/ErrorMapper";
import { WorldManager } from "managers/WorldManager";

declare global {
  interface Memory {
    uuid: number;
    log: Record<string, unknown>;
    defcon: number;
    roomqueue: string[];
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
  }

  // Syntax for adding properties to `global` (ex "global.log")
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace NodeJS {
    interface Global {
      log: any;
      expand: (roomName: string) => string;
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

// When compiling TS to JS and bundling with rollup, the line numbers and file names in error messages change
// This utility uses source maps to get the line numbers and file names of the original, TS source code
export const loop = ErrorMapper.wrapLoop(() => {
  const worldManager = new WorldManager();
  worldManager.run();
});
