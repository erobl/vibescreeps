import "../../src/main";
import {
  getMinManagedWallHits,
  getRampartUpkeepTarget,
  getWallRepairTarget,
  pickTowerFocusTarget,
  shouldActivateSafeMode
} from "../../src/managers/RoomManager";
import { SpawnManager } from "../../src/managers/SpawnManager";
import { assert } from "chai";

function makePos(x: number, y: number) {
  return {
    getRangeTo(other: { pos?: { x: number; y: number }; x?: number; y?: number }) {
      const ox = other.pos ? other.pos.x : (other.x as number);
      const oy = other.pos ? other.pos.y : (other.y as number);
      return Math.max(Math.abs(x - ox), Math.abs(y - oy));
    },
    inRangeTo(other: { pos?: { x: number; y: number }; x?: number; y?: number }, range: number) {
      const ox = other.pos ? other.pos.x : (other.x as number);
      const oy = other.pos ? other.pos.y : (other.y as number);
      return Math.max(Math.abs(x - ox), Math.abs(y - oy)) <= range;
    },
    x,
    y
  };
}

describe("PvP Defense (Wall Scaling, Tower Focus-Fire, Auto Safe Mode & Rampart Defenders)", () => {
  before(() => {
    const g = global as any;
    g.RESOURCE_ENERGY = "energy";
    g.HEAL = "heal";
    g.ATTACK = "attack";
    g.RANGED_ATTACK = "ranged_attack";
    g.WORK = "work";
    g.CLAIM = "claim";
    g.MOVE = "move";
    g.TOUGH = "tough";
    g.STRUCTURE_SPAWN = "spawn";
    g.STRUCTURE_STORAGE = "storage";
    g.STRUCTURE_TERMINAL = "terminal";
    g.STRUCTURE_TOWER = "tower";
    g.STRUCTURE_WALL = "constructedWall";
    g.STRUCTURE_RAMPART = "rampart";
    g.STRUCTURE_CONTAINER = "container";
    g.STRUCTURE_LINK = "link";
    g.STRUCTURE_EXTENSION = "extension";
    g.STRUCTURE_EXTRACTOR = "extractor";
  });

  it("scales wall HP targets dynamically by RCL and Storage energy", () => {
    const mkRoom = (rcl: number, storageEnergy: number) =>
      ({
        controller: { level: rcl },
        storage: { store: { energy: storageEnergy } }
      }) as any;

    assert.equal(getWallRepairTarget(mkRoom(4, 200000)), 50000);
    assert.equal(getWallRepairTarget(mkRoom(3, 400000)), 500000);
    assert.equal(getWallRepairTarget(mkRoom(5, 40000)), 50000);
    assert.equal(getWallRepairTarget(mkRoom(5, 100000)), 200000);
    assert.equal(getWallRepairTarget(mkRoom(5, 200000)), 500000);
    assert.equal(getWallRepairTarget(mkRoom(5, 500000)), 2000000);
    assert.equal(getWallRepairTarget(mkRoom(6, 500000)), 3000000);
    assert.equal(getWallRepairTarget(mkRoom(7, 500000)), 5000000);
  });

  it("focus-fires the killable hostile / healer across all active towers", () => {
    const towers = [
      { pos: makePos(20, 20), store: { energy: 500 } },
      { pos: makePos(22, 20), store: { energy: 500 } }
    ] as any[];

    const farTank = {
      body: [
        { boost: "XLHO2", hits: 100, type: HEAL },
        { boost: "XLHO2", hits: 100, type: HEAL },
        { boost: "XLHO2", hits: 100, type: HEAL },
        { boost: "XLHO2", hits: 100, type: HEAL },
        { boost: "XLHO2", hits: 100, type: HEAL },
        { boost: "XLHO2", hits: 100, type: HEAL },
        { boost: "XLHO2", hits: 100, type: HEAL },
        { boost: "XLHO2", hits: 100, type: HEAL }
      ],
      hits: 2000,
      id: "farTank",
      pos: makePos(45, 45)
    } as any;

    const closeHealer = {
      body: [
        { hits: 100, type: HEAL },
        { hits: 100, type: HEAL }
      ],
      hits: 500,
      id: "closeHealer",
      pos: makePos(24, 20)
    } as any;

    const target = pickTowerFocusTarget(towers, [farTank, closeHealer]);
    assert.equal(target, closeHealer);
  });

  it("activates Safe Mode on player breach near Storage/Spawn but ignores distant NPC invader", () => {
    const room = { memory: { defcon: 1 } } as any;
    const storage = { hits: 10000, hitsMax: 10000, pos: makePos(12, 23), structureType: "storage" } as any;
    const tower = { hits: 3000, hitsMax: 3000, pos: makePos(17, 22), store: { energy: 800 }, structureType: "tower" } as any;

    const npcInvader = {
      getActiveBodyparts: (t: string) => (t === "attack" ? 5 : 0),
      owner: { username: "Invader" },
      pos: makePos(30, 30)
    } as any;
    assert.isFalse(shouldActivateSafeMode(room, [npcInvader], [storage, tower], []));

    const playerBreacher = {
      getActiveBodyparts: (t: string) => (t === "work" ? 10 : 0),
      owner: { username: "ClusterCuss" },
      pos: makePos(14, 23)
    } as any;
    assert.isTrue(shouldActivateSafeMode(room, [playerBreacher], [storage, tower], []));
  });

  it("builds high-DPS 2:1 ATTACK:MOVE Rampart Defenders when rampartDefender is enabled", () => {
    const r6Def = SpawnManager.buildBody("defender", 1800, { rampartDefender: true, rcl: 6 });
    assert.equal(r6Def.filter(p => p === "attack").length, 16);
    assert.equal(r6Def.filter(p => p === "move").length, 8);

    const r7Def = SpawnManager.buildBody("defender", 3000, { rampartDefender: true, rcl: 7 });
    assert.equal(r7Def.filter(p => p === "attack").length, 22);
    assert.equal(r7Def.filter(p => p === "move").length, 11);
  });

  it("computes rampart upkeep target from lowest managed wall while ignoring abandoned walls", () => {
    const room = {
      memory: {
        wallPlan: {
          tiles: [
            { x: 10, y: 10 },
            { x: 11, y: 10 },
            { x: 12, y: 10 }
          ]
        }
      }
    } as any;

    const structures = [
      { hits: 200000, hitsMax: 300000000, pos: makePos(10, 10), structureType: STRUCTURE_WALL },
      { hits: 250000, hitsMax: 300000000, pos: makePos(11, 10), structureType: STRUCTURE_WALL },
      { hits: 50000, hitsMax: 10000000, pos: makePos(12, 10), structureType: STRUCTURE_RAMPART },
      // Abandoned unplanned wall with low HP should be ignored
      { hits: 1000, hitsMax: 300000000, pos: makePos(40, 40), structureType: STRUCTURE_WALL }
    ] as any[];

    assert.equal(getMinManagedWallHits(room, structures), 200000);
    assert.equal(getRampartUpkeepTarget(room, structures), 200000);

    // Falls back to WALL_REPAIR_CAP (50k) when no managed walls exist
    assert.equal(getMinManagedWallHits(room, [structures[2]]), 0);
    assert.equal(getRampartUpkeepTarget(room, [structures[2]]), 50000);
  });
});
