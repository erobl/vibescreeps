import { assert } from "chai";
import { SpawnManager } from "../../src/managers/SpawnManager";

describe("SpawnManager.buildBody", () => {
  before(() => {
    // Define Screeps body part constants in the Node test environment
    (global as any).WORK = "work";
    (global as any).CARRY = "carry";
    (global as any).MOVE = "move";
    (global as any).ATTACK = "attack";
    (global as any).TOUGH = "tough";
    (global as any).CLAIM = "claim";
  });

  it("returns empty body if energy is below 200", () => {
    assert.deepEqual(SpawnManager.buildBody("harvester", 150), []);
  });

  it("builds a 200-energy starter worker for emergency recovery", () => {
    assert.deepEqual(SpawnManager.buildBody("harvester", 200), ["work", "carry", "move"]);
  });

  it("uses leftover 100 energy for WORK at 300 capacity and MOVE at 350", () => {
    assert.deepEqual(SpawnManager.buildBody("upgrader", 300), ["work", "carry", "move", "work"]);
    assert.deepEqual(SpawnManager.buildBody("upgrader", 350), ["work", "carry", "move", "work", "move"]);
  });

  it("scales static harvester up to 5 WORK parts + 2 MOVE", () => {
    assert.deepEqual(SpawnManager.buildBody("harvester", 600, true), [
      "work",
      "work",
      "move",
      "work",
      "work",
      "work",
      "move"
    ]);
  });

  it("scales hauler as CARRY/MOVE pairs up to 16 parts (32 parts at RCL 5+)", () => {
    assert.deepEqual(SpawnManager.buildBody("hauler", 300), ["carry", "move", "carry", "move", "carry", "move"]);
    assert.equal(SpawnManager.buildBody("hauler", 5000).length, 16);
    assert.equal(SpawnManager.buildBody("hauler", 1800, { rcl: 5 }).length, 32);
  });

  it("builds defender bodies across RCL 1 and higher budgets", () => {
    assert.deepEqual(SpawnManager.buildBody("defender", 150), []);
    assert.deepEqual(SpawnManager.buildBody("defender", 200), ["tough", "move", "attack", "move"]);
    assert.deepEqual(SpawnManager.buildBody("defender", 300), ["attack", "move", "attack", "move"]);
    assert.deepEqual(SpawnManager.buildBody("defender", 600), [
      "tough",
      "move",
      "tough",
      "move",
      "attack",
      "move",
      "attack",
      "move",
      "attack",
      "move"
    ]);
  });

  it("builds remote mining bodies (scout, reserver, remoteHarvester, remoteHauler)", () => {
    assert.deepEqual(SpawnManager.buildBody("scout", 50), ["move"]);
    assert.deepEqual(SpawnManager.buildBody("reserver", 650), ["claim", "move"]);
    assert.deepEqual(SpawnManager.buildBody("reserver", 1300), ["claim", "claim", "move", "move"]);
    assert.deepEqual(SpawnManager.buildBody("remoteHarvester", 700), [
      "work",
      "work",
      "carry",
      "move",
      "work",
      "work",
      "work",
      "move",
      "move"
    ]);
    assert.equal(SpawnManager.buildBody("remoteHauler", 1300).length, 26);
    assert.equal(SpawnManager.buildBody("remoteHauler", 1800).length, 32);
  });

  it("scales upgrader and builder bodies based on storage energy", () => {
    // Low storage (<20k): throttles upgrader to 6 parts
    const lowUpg = SpawnManager.buildBody("upgrader", 1300, { hasStorage: true, storageEnergy: 10000, rcl: 4 });
    assert.equal(lowUpg.length, 6);

    // High storage (>100k) at RCL 5 (1800e): spawns WORK-heavy upgrader (up to 12 WORK)
    const heavyUpg = SpawnManager.buildBody("upgrader", 1800, { hasStorage: true, storageEnergy: 150000, rcl: 5 });
    const workParts = heavyUpg.filter(p => p === "work").length;
    assert.equal(workParts, 12);

    // Overflowing storage (>200k) at RCL 6 (2300e): scales up to 15 WORK
    const maxUpg = SpawnManager.buildBody("upgrader", 2300, { hasStorage: true, storageEnergy: 250000, rcl: 6 });
    assert.equal(maxUpg.filter(p => p === "work").length, 15);

    // RCL 3 (800e) with controller container: spawns 6 WORK, 2 CARRY, 2 MOVE
    const rcl3Upg = SpawnManager.buildBody("upgrader", 800, { hasCtrlContainer: true, rcl: 3 });
    assert.equal(rcl3Upg.filter(p => p === "work").length, 6);
    assert.equal(rcl3Upg.length, 10);

    // Builder scales up to 24 parts when storage >= 50k
    const bigBuilder = SpawnManager.buildBody("builder", 1800, { hasStorage: true, storageEnergy: 80000, rcl: 5 });
    assert.equal(bigBuilder.length, 24);

    // RCL 5 with >= 50k storage spawns 12-WORK upgrader for 2x12W consolidation
    const rcl5Upg = SpawnManager.buildBody("upgrader", 1800, { hasStorage: true, storageEnergy: 60000, rcl: 5 });
    assert.equal(rcl5Upg.filter(p => p === "work").length, 12);
  });

  it("builds expansion and RCL 6 mineralHarvester bodies", () => {
    assert.deepEqual(SpawnManager.buildBody("claimer", 750), ["claim", "move", "move", "move"]);
    assert.equal(SpawnManager.buildBody("pioneer", 1300).length, 18);

    const minHarv = SpawnManager.buildBody("mineralHarvester", 2300);
    assert.equal(minHarv.filter(p => p === "work").length, 12);
    assert.equal(minHarv.filter(p => p === "carry").length, 2);
    assert.equal(minHarv.filter(p => p === "move").length, 7);
  });

  it("latches energyOverflow ON at >= 400k and OFF at <= 300k (hysteresis flip-flop)", () => {
    const g = global as any;
    g.RESOURCE_ENERGY = "energy";
    g.FIND_SOURCES = 105;
    g.FIND_STRUCTURES = 107;
    g.FIND_MY_CREEPS = 102;
    g.FIND_CONSTRUCTION_SITES = 111;
    g.FIND_HOSTILE_CREEPS = 103;
    g.FIND_DROPPED_RESOURCES = 106;
    g.FIND_TOMBSTONES = 118;
    g.STRUCTURE_SPAWN = "spawn";
    g.STRUCTURE_EXTENSION = "extension";
    g.STRUCTURE_TOWER = "tower";
    g.STRUCTURE_LINK = "link";
    g.STRUCTURE_CONTAINER = "container";
    g.STRUCTURE_STORAGE = "storage";
    g.STRUCTURE_WALL = "constructedWall";
    g.STRUCTURE_RAMPART = "rampart";

    const makePos = (x: number, y: number) => ({
      inRangeTo: (o: { x: number; y: number }, r: number) => Math.max(Math.abs(x - o.x), Math.abs(y - o.y)) <= r,
      x,
      y
    });

    const storage: any = { pos: makePos(12, 23), store: { energy: 350000 }, structureType: "storage" };
    const ctrlLink: any = { id: "cl", my: true, pos: makePos(13, 6), store: { energy: 500 }, structureType: "link" };
    const storLink: any = { id: "sl", my: true, pos: makePos(13, 22), store: { energy: 0 }, structureType: "link" };
    const wall: any = { hits: 200000, hitsMax: 300000000, pos: makePos(20, 20), structureType: "constructedWall" };
    const memory: any = { defcon: 0 };

    const room: any = {
      controller: { level: 5, my: true, pos: makePos(15, 7) },
      energyCapacityAvailable: 1800,
      find(type: number) {
        if (type === g.FIND_STRUCTURES) {
          return [storage, ctrlLink, storLink, wall];
        }
        if (type === g.FIND_SOURCES) {
          return [{ id: "s1", energy: 3000, pos: makePos(18, 27) }];
        }
        return [];
      },
      memory,
      name: "W54S41",
      storage
    };

    const sm = new SpawnManager(room);

    // 1. Rising through 350k: latch stays OFF -> 3 upgraders, 2 fortifiers
    g.Game = { creeps: {}, time: 9001 };
    let targets = sm.getRoleTargets();
    assert.isFalse(memory.energyOverflow);
    assert.equal(targets.upgrader, 3);
    assert.equal(targets.builder, 2);

    // 2. Hits 400k: latch flips ON -> 4 upgraders, 3 fortifiers
    storage.store.energy = 400000;
    g.Game = { creeps: {}, time: 9002 };
    targets = sm.getRoleTargets();
    assert.isTrue(memory.energyOverflow);
    assert.equal(targets.upgrader, 4);
    assert.equal(targets.builder, 3);

    // 3. Draining through 350k: latch stays ON -> still 4 upgraders, 3 fortifiers
    storage.store.energy = 350000;
    g.Game = { creeps: {}, time: 9003 };
    targets = sm.getRoleTargets();
    assert.isTrue(memory.energyOverflow);
    assert.equal(targets.upgrader, 4);
    assert.equal(targets.builder, 3);

    // 4. Reaches 300k: latch flips OFF -> back to 3 upgraders, 2 fortifiers
    storage.store.energy = 300000;
    g.Game = { creeps: {}, time: 9004 };
    targets = sm.getRoleTargets();
    assert.isFalse(memory.energyOverflow);
    assert.equal(targets.upgrader, 3);
    assert.equal(targets.builder, 2);
  });
});
