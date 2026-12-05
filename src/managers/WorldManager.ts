import { CreepManager } from "managers/CreepManager";
import { RoomManager } from "managers/RoomManager";

export class WorldManager {
  public defcon: number;
  public roomqueue: number[];

  public constructor() {
    this.defcon = Memory.defcon ?? 0;
    this.roomqueue = Memory.roomqueue ?? [];
  }

  public run(): void {
    this.manageMemory();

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

    const creepManager = new CreepManager();
    creepManager.run();

    this.recordStats();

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

  private recordStats(): void {
    if (!Memory.stats) {
      return;
    }
    if (Game.cpu) {
      Memory.stats.cpu = {
        bucket: Game.cpu.bucket,
        limit: Game.cpu.limit,
        used: Game.cpu.getUsed()
      };
    }
    Memory.stats.time = Game.time;
  }
}
