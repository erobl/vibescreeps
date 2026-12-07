import "../../src/main";
import { assert } from "chai";
import { Hauler } from "../../src/creeps/Hauler";
import { RoomCache } from "../../src/utils/RoomCache";
import { Upgrader } from "../../src/creeps/Upgrader";

function makePos(x: number, y: number) {
  return {
    findClosestByRange<T extends { pos: { x: number; y: number } }>(items: T[]): T | null {
      if (items.length === 0) {
        return null;
      }
      let best = items[0];
      let bestD = Math.max(Math.abs(x - best.pos.x), Math.abs(y - best.pos.y));
      for (const item of items) {
        const d = Math.max(Math.abs(x - item.pos.x), Math.abs(y - item.pos.y));
        if (d < bestD) {
          bestD = d;
          best = item;
        }
      }
      return best;
    },
    findInRange<T extends { pos: { x: number; y: number } }>(
      _type: number,
      range: number,
      opts?: { filter?: (i: T) => boolean }
    ): T[] {
      const list: T[] = ((this as any)._nearbyCreeps ?? []) as T[];
      return list.filter(
        c => Math.max(Math.abs(x - c.pos.x), Math.abs(y - c.pos.y)) <= range && (!opts?.filter || opts.filter(c))
      );
    },
    inRangeTo(other: { x: number; y: number }, range: number) {
      return Math.max(Math.abs(x - other.x), Math.abs(y - other.y)) <= range;
    },
    x,
    y
  };
}

describe("Creep roles (Hauler & Upgrader)", () => {
  before(() => {
    const g = global as any;
    g.OK = 0;
    g.ERR_NOT_IN_RANGE = -9;
    g.RESOURCE_ENERGY = "energy";
    g.FIND_STRUCTURES = 107;
    g.FIND_MY_STRUCTURES = 108;
    g.FIND_MY_SPAWNS = 104;
    g.FIND_SOURCES = 105;
    g.FIND_DROPPED_RESOURCES = 106;
    g.FIND_TOMBSTONES = 118;
    g.FIND_HOSTILE_CREEPS = 103;
    g.FIND_CONSTRUCTION_SITES = 111;
    g.FIND_MY_CREEPS = 102;
    g.STRUCTURE_SPAWN = "spawn";
    g.STRUCTURE_EXTENSION = "extension";
    g.STRUCTURE_TOWER = "tower";
    g.STRUCTURE_STORAGE = "storage";
    g.STRUCTURE_LINK = "link";
    g.STRUCTURE_CONTAINER = "container";
    g.STRUCTURE_WALL = "wall";
    g.STRUCTURE_RAMPART = "rampart";
  });

  beforeEach(() => {
    (global as any).Game = { creeps: {}, time: Math.floor(Math.random() * 100000) + 1000 };
  });

  it("Hauler feeds Storage Link at RCL 5 and skips retired Controller Container", () => {
    const ctrlPos = makePos(10, 10);
    const storagePos = makePos(25, 25);
    const storageLink = {
      id: "sLink",
      my: true,
      pos: makePos(25, 26),
      store: { energy: 0, getFreeCapacity: () => 800 },
      structureType: "link"
    };
    const controllerLink = {
      id: "cLink",
      my: true,
      pos: makePos(12, 10),
      store: { energy: 100, getFreeCapacity: () => 700 },
      structureType: "link"
    };
    const ctrlContainer = {
      id: "cCont",
      pos: makePos(11, 10),
      store: { energy: 0, getFreeCapacity: () => 2000 },
      structureType: "container"
    };
    const storage = {
      id: "stor",
      my: true,
      pos: storagePos,
      store: { energy: 50000, getFreeCapacity: () => 950000 },
      structureType: "storage"
    };

    let transferredTo: string | null = null;
    const room: any = {
      controller: { my: true, pos: ctrlPos },
      energyAvailable: 1800,
      energyCapacityAvailable: 1800,
      find(type: number, opts?: { filter?: (x: any) => boolean }) {
        let items: any[] = [];
        if (type === (global as any).FIND_STRUCTURES) {
          items = [storageLink, controllerLink, ctrlContainer, storage];
        } else if (type === (global as any).FIND_MY_STRUCTURES) {
          items = [storageLink, controllerLink, storage];
        } else if (type === (global as any).FIND_SOURCES) {
          items = [{ pos: makePos(40, 40) }];
        }
        return opts?.filter ? items.filter(opts.filter) : items;
      },
      name: "W1N1",
      storage
    };

    const creep: any = {
      memory: { role: "hauler", room: "W1N1", working: true },
      moveTo: () => 0,
      name: "h1",
      pos: makePos(25, 25),
      room,
      store: { energy: 400, getFreeCapacity: () => 0 },
      transfer(target: any) {
        transferredTo = target.id;
        return 0;
      }
    };

    new Hauler(creep).run();
    assert.equal(transferredTo, "sLink", "expected Hauler to feed Storage Link when Controller Link < 400");

    // Now set Controller Link >= 400: Hauler should deposit into Storage and NOT walk to retired ctrlContainer
    controllerLink.store.energy = 600;
    transferredTo = null;
    (global as any).Game.time += 1;
    RoomCache.get(room);
    new Hauler(creep).run();
    assert.equal(transferredTo, "stor", "expected Hauler to deposit into Storage instead of retired ctrlContainer");
  });

  it("Hauler hands off to hungry builders in early RCL rooms without Storage/Controller Container", () => {
    const builder = {
      id: "b1",
      memory: { role: "builder" },
      pos: makePos(20, 20),
      store: { energy: 30, getFreeCapacity: () => 20 }
    };
    let transferredTo: string | null = null;
    const room: any = {
      controller: { my: true, pos: makePos(40, 40) },
      energyAvailable: 350,
      energyCapacityAvailable: 350,
      find(type: number, opts?: { filter?: (x: any) => boolean }) {
        let items: any[] = [];
        if (type === (global as any).FIND_MY_CREEPS) {
          items = [builder];
        }
        return opts?.filter ? items.filter(opts.filter) : items;
      },
      name: "W2N2"
    };

    const creep: any = {
      memory: { role: "hauler", room: "W2N2", working: true },
      moveTo: () => 0,
      name: "h2",
      pos: makePos(20, 21),
      room,
      store: { energy: 150, getFreeCapacity: () => 0 },
      transfer(target: any) {
        transferredTo = target.id;
        return 0;
      }
    };

    new Hauler(creep).run();
    assert.equal(transferredTo, "b1", "expected Hauler to top off hungry builder with 20 free capacity");
  });

  it("Upgrader withdraws from Controller Link before Controller Container", () => {
    const ctrlPos = makePos(10, 10);
    const controllerLink = {
      id: "cLink",
      my: true,
      pos: makePos(11, 10),
      store: { energy: 400 },
      structureType: "link"
    };
    const ctrlContainer = {
      id: "cCont",
      pos: makePos(10, 11),
      store: { energy: 1500 },
      structureType: "container"
    };
    let withdrewFrom: string | null = null;
    const room: any = {
      controller: { my: true, pos: ctrlPos },
      energyAvailable: 1800,
      energyCapacityAvailable: 1800,
      find(type: number, opts?: { filter?: (x: any) => boolean }) {
        let items: any[] = [];
        if (type === (global as any).FIND_STRUCTURES) {
          items = [controllerLink, ctrlContainer];
        } else if (type === (global as any).FIND_MY_STRUCTURES) {
          items = [controllerLink];
        }
        return opts?.filter ? items.filter(opts.filter) : items;
      },
      name: "W1N1"
    };

    const creep: any = {
      memory: { role: "upgrader", room: "W1N1", working: false },
      moveTo: () => 0,
      name: "u1",
      pos: makePos(11, 11),
      room,
      store: { energy: 0, getFreeCapacity: () => 100 },
      withdraw(target: any) {
        withdrewFrom = target.id;
        return 0;
      }
    };

    new Upgrader(creep).run();
    assert.equal(withdrewFrom, "cLink", "expected Upgrader to prefer Controller Link over Controller Container");
  });
});
