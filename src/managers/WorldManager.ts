import { CreepManager } from "managers/CreepManager";
import { RoomManager } from "managers/RoomManager";

export class WorldManager {
  public defcon: number;
  public roomqueue: string[];

  public constructor() {
    this.defcon = Memory.defcon ?? 0;
    this.roomqueue = Memory.roomqueue ?? [];
  }

  public run(): void {
    const t0 = Game.cpu ? Game.cpu.getUsed() : 0;
    this.manageMemory();
    const tMem = Game.cpu ? Game.cpu.getUsed() : 0;

    let maxDefcon = 0;
    for (const roomName in Game.rooms) {
      const room = Game.rooms[roomName];
      if (room.controller && room.controller.my) {
        const roomManager = new RoomManager(room);
        roomManager.run();
        if (room.memory.defcon > maxDefcon) {
          maxDefcon = room.memory.defcon;
        }
      }
    }
    Memory.defcon = maxDefcon;
    this.defcon = maxDefcon;
    const tRooms = Game.cpu ? Game.cpu.getUsed() : 0;

    const creepManager = new CreepManager();
    creepManager.run();
    const tCreeps = Game.cpu ? Game.cpu.getUsed() : 0;

    this.recordStats({
      creeps: tCreeps - tRooms,
      memory: tMem - t0,
      rooms: tRooms - tMem
    });

    if (Game.cpu && typeof Game.cpu.generatePixel === "function" && Game.cpu.bucket === 10000) {
      Game.cpu.generatePixel();
    }
  }

  private manageMemory(): void {
    for (const name in Memory.creeps) {
      if (!(name in Game.creeps)) {
        delete Memory.creeps[name];
        for (const roomName in Game.rooms) {
          const allocation = Game.rooms[roomName].memory?.creepAllocation;
          if (allocation && name in allocation) {
            delete allocation[name];
          }
        }
      }
    }

    if (Memory.defcon === undefined) {
      Memory.defcon = 0;
    }
    if (Memory.roomqueue === undefined) {
      Memory.roomqueue = [];
    }
    if (Memory.stats === undefined) {
      Memory.stats = {};
    }
    if (Memory.stats.progress === undefined) {
      Memory.stats.progress = {};
    }
    if (Memory.stats.progressPercentage === undefined) {
      Memory.stats.progressPercentage = {};
    }
    if (Memory.stats.creepRoles === undefined) {
      Memory.stats.creepRoles = {};
    }
    if (Memory.stats.minCreepRoles === undefined) {
      Memory.stats.minCreepRoles = {};
    }
  }

  private recordStats(breakdown?: { memory: number; rooms: number; creeps: number }): void {
    if (!Memory.stats) {
      return;
    }

    const progress: Record<string, number> = {};
    const progressPercentage: Record<string, number> = {};
    const creepRoles: Record<string, Record<string, number>> = {};

    for (const roomName in Game.rooms) {
      const room = Game.rooms[roomName];
      if (!room.controller || !room.controller.my) {
        continue;
      }
      progress[roomName] = room.controller.progress;
      progressPercentage[roomName] =
        room.controller.progressTotal > 0
          ? Math.round((room.controller.progress / room.controller.progressTotal) * 1000) / 10
          : 100;
      creepRoles[roomName] = {};
    }

    for (const name in Game.creeps) {
      const creep = Game.creeps[name];
      const rName = creep.memory?.room;
      const role = creep.memory?.role;
      if (rName && role && creepRoles[rName]) {
        creepRoles[rName][role] = (creepRoles[rName][role] ?? 0) + 1;
      }
    }

    Memory.stats.progress = progress;
    Memory.stats.progressPercentage = progressPercentage;
    Memory.stats.creepRoles = creepRoles;
    delete Memory.stats.minCreepRoles;

    if (Game.cpu) {
      Memory.stats.cpu = {
        breakdown,
        bucket: Game.cpu.bucket,
        limit: Game.cpu.limit,
        used: Game.cpu.getUsed()
      };
    }
    Memory.stats.time = Game.time;
  }
}
