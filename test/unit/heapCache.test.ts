import "../../src/main";
import { assert } from "chai";
import { LinkManager } from "../../src/managers/LinkManager";
import { MemHack } from "../../src/utils/MemHack";
import { PathCache } from "../../src/utils/PathCache";
import { RoomCache } from "../../src/utils/RoomCache";

class MockCostMatrix {
  private data = new Uint8Array(2500);
  public set(x: number, y: number, val: number): void {
    this.data[y * 50 + x] = val;
  }
  public get(x: number, y: number): number {
    return this.data[y * 50 + x];
  }
  public clone(): MockCostMatrix {
    const copy = new MockCostMatrix();
    copy.data.set(this.data);
    return copy;
  }
}

function makePos(x: number, y: number, roomName = "W54S41"): any {
  return {
    getDirectionTo(other: { x: number; y: number }): number {
      const dx = other.x - x;
      const dy = other.y - y;
      if (dx === 0 && dy < 0) return TOP;
      if (dx > 0 && dy < 0) return TOP_RIGHT;
      if (dx > 0 && dy === 0) return RIGHT;
      if (dx > 0 && dy > 0) return BOTTOM_RIGHT;
      if (dx === 0 && dy > 0) return BOTTOM;
      if (dx < 0 && dy > 0) return BOTTOM_LEFT;
      if (dx < 0 && dy === 0) return LEFT;
      return TOP_LEFT;
    },
    inRangeTo(other: { x: number; y: number; roomName?: string }, range: number): boolean {
      if (other.roomName && other.roomName !== roomName) return false;
      return Math.max(Math.abs(x - other.x), Math.abs(y - other.y)) <= range;
    },
    isEqualTo(other: { x: number; y: number; roomName?: string }): boolean {
      return x === other.x && y === other.y && (!other.roomName || other.roomName === roomName);
    },
    isNearTo(other: { x: number; y: number; roomName?: string }): boolean {
      if (other.roomName && other.roomName !== roomName) return false;
      return Math.max(Math.abs(x - other.x), Math.abs(y - other.y)) <= 1;
    },
    roomName,
    x,
    y
  };
}

describe("Heap Caching Pack", () => {
  const g = global as any;

  before(() => {
    g.STRUCTURE_ROAD = "road";
    g.STRUCTURE_WALL = "constructedWall";
    g.STRUCTURE_CONTAINER = "container";
    g.STRUCTURE_RAMPART = "rampart";
    g.FIND_STRUCTURES = 107;
    g.FIND_CREEPS = 101;
    g.FIND_SOURCES = 105;
    g.FIND_MY_CREEPS = 102;
    g.FIND_CONSTRUCTION_SITES = 111;
    g.FIND_MY_CONSTRUCTION_SITES = 114;
    g.STRUCTURE_TERMINAL = "terminal";
    g.FIND_HOSTILE_CREEPS = 103;
    g.FIND_DROPPED_RESOURCES = 106;
    g.FIND_TOMBSTONES = 118;
    g.RESOURCE_ENERGY = "energy";
    g.OK = 0;
    g.TOP = 1;
    g.TOP_RIGHT = 2;
    g.RIGHT = 3;
    g.BOTTOM_RIGHT = 4;
    g.BOTTOM = 5;
    g.BOTTOM_LEFT = 6;
    g.LEFT = 7;
    g.TOP_LEFT = 8;
  });

  afterEach(() => {
    PathCache.clearAll();
    RoomCache.resetHeap();
    LinkManager.resetCache();
    delete g.PathFinder;
    delete g.RawMemory;
  });

  describe("MemHack", () => {
    it("reuses cached Memory on consecutive ticks without re-parsing", () => {
      const firstMem = { creeps: { c1: { role: "miner" } }, defcon: 0 };
      let getterCalls = 0;
      g.RawMemory = {};
      g.Game = { time: 100 };

      Object.defineProperty(g, "Memory", {
        configurable: true,
        get() {
          getterCalls += 1;
          return firstMem;
        }
      });

      // Tick 100: initial parse
      MemHack.pretick();
      assert.equal(getterCalls, 1);

      // Tick 101: consecutive tick — should bypass getter and set RawMemory._parsed
      g.Game.time = 101;
      MemHack.pretick();
      assert.equal(getterCalls, 1);
      assert.strictEqual(g.Memory, firstMem);
      assert.strictEqual(g.RawMemory._parsed, firstMem);
    });
  });

  describe("PathCache", () => {
    it("caches room CostMatrix for 50 ticks and clones when avoiding creeps", () => {
      let findStructuresCalls = 0;
      g.PathFinder = { CostMatrix: MockCostMatrix };
      g.Game = {
        creeps: {},
        rooms: {
          W54S41: {
            find(type: number) {
              if (type === FIND_STRUCTURES) {
                findStructuresCalls += 1;
                return [
                  { pos: { x: 10, y: 10 }, structureType: STRUCTURE_ROAD },
                  { pos: { x: 11, y: 10 }, structureType: STRUCTURE_WALL }
                ];
              }
              if (type === FIND_MY_CONSTRUCTION_SITES) {
                return [
                  { pos: { x: 13, y: 23 }, structureType: STRUCTURE_TERMINAL },
                  { pos: { x: 14, y: 23 }, structureType: STRUCTURE_ROAD }
                ];
              }
              if (type === FIND_CREEPS) {
                return [{ pos: { x: 12, y: 10 } }];
              }
              return [];
            },
            name: "W54S41"
          }
        },
        time: 1000
      };

      const m1 = PathCache.getRoomCostMatrix("W54S41", false);
      assert.equal(findStructuresCalls, 1);
      assert.equal(m1.get(10, 10), 1);
      assert.equal(m1.get(11, 10), 255);
      assert.equal(m1.get(13, 23), 255);
      assert.equal(m1.get(14, 23), 0);

      // 20 ticks later: reused without calling room.find
      g.Game.time = 1020;
      const m2 = PathCache.getRoomCostMatrix("W54S41", false);
      assert.equal(findStructuresCalls, 1);
      assert.strictEqual(m2, m1);

      // avoidCreeps clones without mutating cached base matrix
      const mAvoid = PathCache.getRoomCostMatrix("W54S41", true);
      assert.equal(mAvoid.get(12, 10), 255);
      assert.equal(m1.get(12, 10), 0);

      // Unvisited room returns empty CostMatrix instead of failing
      const mUnseen = PathCache.getRoomCostMatrix("W55S41", false);
      assert.equal(mUnseen.get(10, 10), 0);

      // 50 ticks later: refreshes
      g.Game.time = 1050;
      PathCache.getRoomCostMatrix("W54S41", false);
      assert.equal(findStructuresCalls, 2);
    });

    it("reuses heap paths across ticks, shares routes, and handles room border teleports", () => {
      let searchCalls = 0;
      const crossRoomPath = [
        makePos(0, 25, "W54S41"),
        makePos(49, 25, "W55S41"),
        makePos(48, 25, "W55S41")
      ];
      g.PathFinder = {
        CostMatrix: MockCostMatrix,
        search() {
          searchCalls += 1;
          return { incomplete: false, path: crossRoomPath };
        }
      };

      const moves1: number[] = [];
      const creep1: any = {
        fatigue: 0,
        move(dir: number) {
          moves1.push(dir);
          return OK;
        },
        name: "c1",
        pos: makePos(1, 25, "W54S41"),
        room: { name: "W54S41" }
      };

      const moves2: number[] = [];
      const creep2: any = {
        fatigue: 0,
        move(dir: number) {
          moves2.push(dir);
          return OK;
        },
        name: "c2",
        pos: makePos(1, 25, "W54S41"),
        room: { name: "W54S41" }
      };

      g.Game = {
        creeps: { c1: creep1, c2: creep2 },
        rooms: {},
        time: 2000
      };

      const target = makePos(48, 25, "W55S41");

      // Tick 2000: creep1 computes path and steps onto exit (0,25)
      PathCache.moveTo(creep1, target, 0);
      assert.equal(searchCalls, 1);
      assert.deepEqual(moves1, [LEFT]);

      // Tick 2001: engine auto-teleports creep1 to (49,25,W55S41); lookahead skips exit tile and moves LEFT to (48,25)
      g.Game.time = 2001;
      creep1.pos = makePos(49, 25, "W55S41");
      creep1.room = { name: "W55S41" };
      PathCache.moveTo(creep1, target, 0);
      assert.equal(searchCalls, 1);
      assert.deepEqual(moves1, [LEFT, LEFT]);

      // Creep2 from the same start -> target reuses shared routeCache with zero extra PathFinder.search calls
      PathCache.moveTo(creep2, target, 0);
      assert.equal(searchCalls, 1);
      assert.deepEqual(moves2, [LEFT]);
    });
  });

  describe("RoomCache & LinkManager heap caches", () => {
    it("caches immutable Source IDs across ticks via Game.getObjectById", () => {
      let findSourcesCalls = 0;
      const srcObj: any = { energy: 3000, id: "src_id_1", pos: makePos(15, 33) };
      const room: any = {
        find(type: number) {
          if (type === FIND_SOURCES) {
            findSourcesCalls += 1;
            return [srcObj];
          }
          return [];
        },
        name: "W55S41"
      };

      g.Game = {
        creeps: {},
        getObjectById(id: string) {
          return id === "src_id_1" ? srcObj : null;
        },
        time: 3000
      };

      const snap1 = RoomCache.get(room);
      assert.equal(snap1.sources.length, 1);
      assert.equal(findSourcesCalls, 1);

      // Next tick: FIND_SOURCES should not be called again
      g.Game.time = 3001;
      const snap2 = RoomCache.get(room);
      assert.equal(snap2.sources.length, 1);
      assert.strictEqual(snap2.sources[0], srcObj);
      assert.equal(findSourcesCalls, 1);
    });

    it("caches LinkManager.classifyLinks per room until links change", () => {
      let rangeChecks = 0;
      const makeTrackedPos = (x: number, y: number) => ({
        inRangeTo(other: { x: number; y: number }, range: number) {
          rangeChecks += 1;
          return Math.max(Math.abs(x - other.x), Math.abs(y - other.y)) <= range;
        },
        x,
        y
      });

      const controller: any = { pos: makeTrackedPos(13, 10), room: { name: "W54S41" } };
      const storage: any = { pos: makeTrackedPos(28, 14) };
      const sources: any[] = [{ pos: makeTrackedPos(20, 5) }];
      const ctrlLink: any = { id: "l_ctrl", pos: makeTrackedPos(15, 10), room: { name: "W54S41" } };
      const storLink: any = { id: "l_stor", pos: makeTrackedPos(28, 15), room: { name: "W54S41" } };

      const r1 = LinkManager.classifyLinks([ctrlLink, storLink], controller, storage, sources);
      assert.strictEqual(r1.controllerLink, ctrlLink);
      assert.strictEqual(r1.storageLink, storLink);
      const checksAfterFirst = rangeChecks;
      assert.isAbove(checksAfterFirst, 0);

      // Second call with same links + storage hits heap cache (zero range checks)
      const r2 = LinkManager.classifyLinks([ctrlLink, storLink], controller, storage, sources);
      assert.strictEqual(r2.controllerLink, ctrlLink);
      assert.strictEqual(r2.storageLink, storLink);
      assert.equal(rangeChecks, checksAfterFirst);
    });
  });
});
