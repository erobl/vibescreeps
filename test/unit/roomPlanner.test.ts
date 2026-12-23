import "../../src/main";
import { assert } from "chai";
import { RoomPlanner } from "../../src/managers/RoomPlanner";

function makePos(x: number, y: number, roomName = "W1N1") {
  return {
    findInRange() {
      return [];
    },
    findPathTo() {
      return [];
    },
    getRangeTo(a: any, b?: number) {
      const tx = typeof a === "number" ? a : a.x;
      const ty = typeof a === "number" ? (b as number) : a.y;
      return Math.max(Math.abs(x - tx), Math.abs(y - ty));
    },
    inRangeTo(a: any, b: number, c?: number) {
      if (typeof a === "number") {
        return Math.max(Math.abs(x - a), Math.abs(y - b)) <= (c as number);
      }
      return Math.max(Math.abs(x - a.x), Math.abs(y - a.y)) <= b;
    },
    roomName,
    x,
    y
  };
}

function makeRoomMock(opts: {
  rcl: number;
  spawnPos?: { x: number; y: number };
  storagePos?: { x: number; y: number };
  controllerPos?: { x: number; y: number };
  wallTiles?: { x: number; y: number; type: "wall" | "rampart" }[];
  terrainFn?: (x: number, y: number) => number;
}) {
  const createdSites: { x: number; y: number; type: string }[] = [];
  const spawnPos = opts.spawnPos ?? { x: 25, y: 25 };
  const ctrlPos = opts.controllerPos ?? { x: 10, y: 10 };
  const storage = opts.storagePos ? { pos: makePos(opts.storagePos.x, opts.storagePos.y), structureType: "storage" } : undefined;
  const spawn = { pos: makePos(spawnPos.x, spawnPos.y), structureType: "spawn" };
  const terrain = {
    get(x: number, y: number): number {
      if (x === 0 || x === 49 || y === 0 || y === 49) {
        return 1;
      }
      return opts.terrainFn ? opts.terrainFn(x, y) : 0;
    }
  };

  const memory: any = {
    wallPlan: opts.wallTiles ? { buildEnabled: false, computedAt: 1, tiles: opts.wallTiles } : undefined
  };

  const room: any = {
    controller: {
      level: opts.rcl,
      my: true,
      pos: makePos(ctrlPos.x, ctrlPos.y)
    },
    createConstructionSite(x: number, y: number, type: string) {
      createdSites.push({ type, x, y });
      return 0;
    },
    find(type: number, filterOpts?: { filter: (s: any) => boolean }) {
      let items: any[] = [];
      if (type === (global as any).FIND_MY_SPAWNS) {
        items = [spawn];
      } else if (type === (global as any).FIND_SOURCES) {
        items = [{ pos: makePos(40, 40) }];
      } else if (type === (global as any).FIND_MY_STRUCTURES) {
        items = storage ? [spawn, storage] : [spawn];
      } else if (type === (global as any).FIND_STRUCTURES) {
        items = storage ? [spawn, storage] : [spawn];
      } else if (type === (global as any).FIND_CONSTRUCTION_SITES) {
        items = createdSites.map(s => ({ pos: makePos(s.x, s.y), structureType: s.type }));
      }
      return filterOpts && filterOpts.filter ? items.filter(filterOpts.filter) : items;
    },
    getTerrain() {
      return terrain;
    },
    lookForAt(lookType: string, x: number, y: number) {
      if (lookType === (global as any).LOOK_STRUCTURES) {
        const res: any[] = [];
        if (spawnPos.x === x && spawnPos.y === y) {
          res.push(spawn);
        }
        if (opts.storagePos && opts.storagePos.x === x && opts.storagePos.y === y) {
          res.push(storage);
        }
        return res;
      }
      if (lookType === (global as any).LOOK_CONSTRUCTION_SITES) {
        return createdSites.filter(s => s.x === x && s.y === y);
      }
      return [];
    },
    memory,
    name: "W1N1",
    storage
  };

  return { createdSites, room };
}

describe("RoomPlanner", () => {
  before(() => {
    const g = global as any;
    g.OK = 0;
    g.TERRAIN_MASK_WALL = 1;
    g.FIND_MY_SPAWNS = 104;
    g.FIND_SOURCES = 105;
    g.FIND_MINERALS = 116;
    g.FIND_MY_STRUCTURES = 108;
    g.FIND_STRUCTURES = 107;
    g.FIND_CONSTRUCTION_SITES = 111;
    g.LOOK_STRUCTURES = "structure";
    g.LOOK_CONSTRUCTION_SITES = "constructionSite";
    g.STRUCTURE_SPAWN = "spawn";
    g.STRUCTURE_EXTENSION = "extension";
    g.STRUCTURE_TOWER = "tower";
    g.STRUCTURE_STORAGE = "storage";
    g.STRUCTURE_LINK = "link";
    g.STRUCTURE_TERMINAL = "terminal";
    g.STRUCTURE_EXTRACTOR = "extractor";
    g.STRUCTURE_LAB = "lab";
    g.STRUCTURE_CONTAINER = "container";
    g.STRUCTURE_ROAD = "road";
    g.CONTROLLER_STRUCTURES = {
      extension: { 1: 0, 2: 5, 3: 10, 4: 20, 5: 30, 6: 40, 7: 50, 8: 60 },
      lab: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 3, 7: 6, 8: 10 },
      link: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 2, 6: 3, 7: 4, 8: 6 },
      storage: { 1: 0, 2: 0, 3: 0, 4: 1, 5: 1, 6: 1, 7: 1, 8: 1 },
      tower: { 1: 0, 2: 0, 3: 1, 4: 1, 5: 2, 6: 2, 7: 3, 8: 6 }
    };
    g.RoomPosition = class {
      public x: number;
      public y: number;
      public roomName: string;
      public constructor(x: number, y: number, roomName: string) {
        this.x = x;
        this.y = y;
        this.roomName = roomName;
      }
    };
  });

  beforeEach(() => {
    (global as any).Game = { spawns: {}, time: 500 };
  });

  it("places extensions in compact 5-extension flower pods strictly inside planned walls", () => {
    // Wall barrier at x = 26 blocking everything east of Spawn (25, 25)
    const wallTiles: { x: number; y: number; type: "wall" }[] = [];
    for (let y = 2; y <= 47; y++) {
      wallTiles.push({ type: "wall", x: 26, y });
    }

    const { createdSites, room } = makeRoomMock({ rcl: 2, spawnPos: { x: 25, y: 25 }, wallTiles });
    new RoomPlanner(room).run();

    const extensions = createdSites.filter(s => s.type === "extension");
    assert.equal(extensions.length, 4, "expected 4 flower pod extensions placed alongside 1 source container (MAX_CONCURRENT_SITES=5)");
    // Every placed extension must be strictly west of the wall barrier (x < 26)
    for (const ext of extensions) {
      assert.isBelow(ext.x, 26, `extension (${ext.x},${ext.y}) crossed wall barrier at x=26`);
    }
    // All 5 extensions of the flower pod must be within Chebyshev range 1 of a single shared center tile
    const minX = Math.min(...extensions.map(e => e.x));
    const maxX = Math.max(...extensions.map(e => e.x));
    const minY = Math.min(...extensions.map(e => e.y));
    const maxY = Math.max(...extensions.map(e => e.y));
    assert.isAtMost(maxX - minX, 2, "expected flower pod width <= 3");
    assert.isAtMost(maxY - minY, 2, "expected flower pod height <= 3");
  });

  it("prioritizes RCL 5 Links ahead of extensions and places Storage Link at range 1", () => {
    const { createdSites, room } = makeRoomMock({
      controllerPos: { x: 12, y: 25 },
      rcl: 5,
      spawnPos: { x: 25, y: 25 },
      storagePos: { x: 25, y: 21 }
    });
    new RoomPlanner(room).run();

    const links = createdSites.filter(s => s.type === "link");
    assert.equal(links.length, 2, "expected both Controller Link and Storage Link placed first at RCL 5");

    // Storage Link should be adjacent (range 1) to Storage (25, 21)
    const storageLink = links.find(l => Math.max(Math.abs(l.x - 25), Math.abs(l.y - 21)) === 1);
    assert.isDefined(storageLink, "expected Storage Link at range 1 from Storage");

    // Controller Link should be within range 2 of Controller (12, 25)
    const ctrlLink = links.find(l => Math.max(Math.abs(l.x - 12), Math.abs(l.y - 25)) <= 2);
    assert.isDefined(ctrlLink, "expected Controller Link within range 2 of Controller");
  });

  it("caches next-RCL buildPreview in RoomMemory", () => {
    const { room } = makeRoomMock({
      controllerPos: { x: 12, y: 25 },
      rcl: 4,
      spawnPos: { x: 25, y: 25 },
      storagePos: { x: 25, y: 21 }
    });
    new RoomPlanner(room).run();

    assert.isDefined(room.memory.buildPreview);
    assert.equal(room.memory.buildPreview.targetRcl, 5);
    const previewLinks = room.memory.buildPreview.items.filter((i: any) => i.type === "link");
    assert.equal(previewLinks.length, 2);
  });

  it("places odd-parity checkerboard roads around built base structures once RCL 3+ buildings are done", () => {
    const { createdSites, room } = makeRoomMock({
      controllerPos: { x: 10, y: 10 },
      rcl: 3,
      spawnPos: { x: 25, y: 25 }
    });
    // Pretend all RCL 3 extensions (10) & tower (1) are already built so activeSites === 0 before planBaseRoads
    const origFind = room.find.bind(room);
    const builtStructs = [
      { pos: makePos(25, 25), structureType: "spawn" },
      { pos: makePos(25, 23), structureType: "tower" },
      ...Array.from({ length: 10 }, (_, i) => ({ pos: makePos(25, 25), structureType: "extension", id: `e${i}` }))
    ];
    room.find = (type: number, filterOpts?: { filter: (s: any) => boolean }) => {
      if (type === (global as any).FIND_SOURCES) {
        return [];
      }
      if (type === (global as any).FIND_MY_STRUCTURES) {
        return filterOpts?.filter ? builtStructs.filter(filterOpts.filter) : builtStructs;
      }
      if (type === (global as any).FIND_STRUCTURES) {
        return filterOpts?.filter ? builtStructs.filter(filterOpts.filter) : builtStructs;
      }
      return origFind(type, filterOpts);
    };

    // Reserve (26,25) as a planned Link coordinate — planBaseRoads must NOT build a road over it
    room.memory.buildPreview = {
      items: [{ type: "link", x: 26, y: 25 }],
      targetRcl: 5
    };

    new RoomPlanner(room).run();

    const roads = createdSites.filter(s => s.type === "road");
    assert.isAbove(roads.length, 0, "expected checkerboard base roads to be placed");
    for (const r of roads) {
      assert.isFalse(r.x === 26 && r.y === 25, "road must never be built on a planned buildPreview coordinate");
      assert.equal(
        Math.abs(r.x - 25 + (r.y - 25)) % 2,
        1,
        `road at (${r.x},${r.y}) must be on an odd-parity alley tile`
      );
    }
  });

  it("places RCL 6 3rd Link on the farthest source from Storage and previews Terminal & Extractor", () => {
    const { createdSites, room } = makeRoomMock({
      controllerPos: { x: 12, y: 25 },
      rcl: 6,
      spawnPos: { x: 25, y: 25 },
      storagePos: { x: 25, y: 21 }
    });
    const origFind = room.find.bind(room);
    const nearSource = { pos: makePos(24, 15) }; // range 6 from storage
    const farSource = { pos: makePos(30, 42) }; // range 21 from storage
    const existingLinks = [
      { pos: makePos(13, 25), structureType: "link" }, // controller link
      { pos: makePos(25, 22), structureType: "link" } // storage link
    ];
    room.find = (type: number, filterOpts?: { filter: (s: any) => boolean }) => {
      if (type === (global as any).FIND_SOURCES) {
        return [nearSource, farSource];
      }
      if (type === (global as any).FIND_MINERALS) {
        return [{ pos: makePos(5, 5) }];
      }
      if (type === (global as any).FIND_MY_STRUCTURES) {
        const list = [...origFind(type), ...existingLinks];
        return filterOpts?.filter ? list.filter(filterOpts.filter) : list;
      }
      return origFind(type, filterOpts);
    };

    new RoomPlanner(room).run();

    const newLinks = createdSites.filter(s => s.type === "link");
    assert.equal(newLinks.length, 1);
    assert.isTrue(
      Math.max(Math.abs(newLinks[0].x - 30), Math.abs(newLinks[0].y - 42)) <= 2,
      `expected 3rd link near far source (30,42), got (${newLinks[0].x},${newLinks[0].y})`
    );
    const previewTypes = room.memory.buildPreview.items.map((i: any) => i.type);
    assert.include(previewTypes, "terminal");
    assert.include(previewTypes, "extractor");
    assert.include(previewTypes, "lab");
    assert.isDefined(room.memory.labCluster);
  });
});
