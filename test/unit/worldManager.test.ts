import "../../src/main";
import { assert } from "chai";
import { WorldManager } from "../../src/managers/WorldManager";

describe("WorldManager", () => {
  beforeEach(() => {
    (global as any).Game = {
      cpu: {
        bucket: 5000,
        generatePixel: () => 0,
        getUsed: () => 1.5,
        limit: 20
      },
      creeps: {},
      rooms: {},
      spawns: {},
      time: 1000
    };
    (global as any).Memory = {
      creeps: {},
      defcon: 0,
      roomqueue: [],
      stats: {}
    };
  });

  it("cleans dead creeps from Memory.creeps and room.memory.creepAllocation", () => {
    (global as any).Memory.creeps = {
      aliveCreep: { role: "harvester", room: "W1N1", working: false },
      deadCreep: { role: "hauler", room: "W1N1", working: false }
    };
    (global as any).Game.creeps = {
      aliveCreep: { memory: { role: "harvester", room: "W1N1", working: false }, name: "aliveCreep", spawning: true }
    };
    (global as any).Game.rooms = {
      W1N1: {
        controller: { my: false },
        memory: {
          creepAllocation: {
            aliveCreep: "cont1",
            deadCreep: "cont2"
          }
        }
      }
    };

    const wm = new WorldManager();
    wm.run();

    assert.isUndefined((global as any).Memory.creeps.deadCreep);
    assert.isDefined((global as any).Memory.creeps.aliveCreep);
    assert.isUndefined((global as any).Game.rooms.W1N1.memory.creepAllocation.deadCreep);
    assert.equal((global as any).Game.rooms.W1N1.memory.creepAllocation.aliveCreep, "cont1");
  });

  it("calls generatePixel only when bucket === 10000", () => {
    let pixelCalls = 0;
    (global as any).Game.cpu.generatePixel = () => {
      pixelCalls += 1;
      return 0;
    };

    (global as any).Game.cpu.bucket = 9999;
    new WorldManager().run();
    assert.equal(pixelCalls, 0);

    (global as any).Game.cpu.bucket = 10000;
    new WorldManager().run();
    assert.equal(pixelCalls, 1);
  });

  it("records CPU stats and per-room breakdown in Memory.stats", () => {
    (global as any).Game.cpu.bucket = 8500;
    (global as any).Game.cpu.limit = 20;
    (global as any).Game.cpu.getUsed = () => 3.25;

    new WorldManager().run();

    const stats = (global as any).Memory.stats;
    assert.isDefined(stats);
    assert.equal(stats.cpu.bucket, 8500);
    assert.equal(stats.cpu.limit, 20);
    assert.isNumber(stats.cpu.used);
    assert.isDefined(stats.cpu.breakdown);
  });
});
