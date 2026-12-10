import "../../src/main";
import { assert } from "chai";
import { LabManager } from "../../src/managers/LabManager";

function makePos(x: number, y: number) {
  return {
    inRangeTo(other: { x: number; y: number }, range: number) {
      return Math.max(Math.abs(x - other.x), Math.abs(y - other.y)) <= range;
    },
    x,
    y
  };
}

describe("LabManager", () => {
  before(() => {
    const g = global as any;
    g.OK = 0;
    g.FIND_STRUCTURES = 107;
    g.STRUCTURE_LAB = "lab";
    g.LAB_REACTION_AMOUNT = 5;
    g.RESOURCE_HYDROGEN = "H";
    g.RESOURCE_OXYGEN = "O";
    g.RESOURCE_UTRIUM = "U";
    g.RESOURCE_LEMERGIUM = "L";
    g.RESOURCE_KEANIUM = "K";
    g.RESOURCE_ZYNTHIUM = "Z";
    g.RESOURCE_CATALYST = "X";
    g.RESOURCE_HYDROXIDE = "OH";
    g.RESOURCE_ZYNTHIUM_KEANITE = "ZK";
    g.RESOURCE_UTRIUM_LEMERGITE = "UL";
    g.RESOURCE_GHODIUM = "G";
    g.RESOURCE_GHODIUM_HYDRIDE = "GH";
    g.RESOURCE_GHODIUM_OXIDE = "GO";
    g.RESOURCE_UTRIUM_HYDRIDE = "UH";
    g.RESOURCE_KEANIUM_OXIDE = "KO";
    g.RESOURCE_LEMERGIUM_OXIDE = "LO";
    g.RESOURCE_LEMERGIUM_HYDRIDE = "LH";
    g.RESOURCE_ZYNTHIUM_HYDRIDE = "ZH";
  });

  it("classifies 2 input labs and output labs using cluster anchor and range-2 fallback", () => {
    const i1 = { id: "i1", pos: makePos(11, 11) } as any;
    const i2 = { id: "i2", pos: makePos(12, 12) } as any;
    const o1 = { id: "o1", pos: makePos(12, 10) } as any;
    const o2 = { id: "o2", pos: makePos(10, 12) } as any;

    const withAnchor = LabManager.classifyLabs([o1, i1, o2, i2], { x: 10, y: 10 });
    assert.equal(withAnchor.inputLab1, i1);
    assert.equal(withAnchor.inputLab2, i2);
    assert.equal(withAnchor.outputLabs.length, 2);

    const fallback = LabManager.classifyLabs([o1, i1, o2, i2]);
    assert.isNotNull(fallback.inputLab1);
    assert.isNotNull(fallback.inputLab2);
    assert.equal(fallback.outputLabs.length, 2);
  });

  it("selects highest-priority reaction supported by available stocks", () => {
    const stocks: Record<string, number> = {
      [RESOURCE_ZYNTHIUM]: 3000,
      [RESOURCE_KEANIUM]: 2500
    };
    const plan = LabManager.selectReaction(res => stocks[res] ?? 0);
    assert.isNotNull(plan);
    assert.equal(plan?.input1, RESOURCE_ZYNTHIUM);
    assert.equal(plan?.input2, RESOURCE_KEANIUM);
    assert.equal(plan?.output, RESOURCE_ZYNTHIUM_KEANITE);

    // If ZK is already maxed out and U+L are available, pick UL
    stocks[RESOURCE_ZYNTHIUM_KEANITE] = 60000;
    stocks[RESOURCE_UTRIUM] = 1000;
    stocks[RESOURCE_LEMERGIUM] = 1000;
    const plan2 = LabManager.selectReaction(res => stocks[res] ?? 0);
    assert.equal(plan2?.output, RESOURCE_UTRIUM_LEMERGITE);
  });

  it("runs reactions on ready output labs when input labs have reagents", () => {
    (global as any).Game = { time: 100 };
    const reactionsRun: [string, string][] = [];
    const i1 = {
      id: "lab1",
      mineralType: RESOURCE_ZYNTHIUM,
      my: true,
      pos: makePos(11, 11),
      store: { [RESOURCE_ZYNTHIUM]: 500, getFreeCapacity: () => 2500 },
      structureType: STRUCTURE_LAB
    } as any;
    const i2 = {
      id: "lab2",
      mineralType: RESOURCE_KEANIUM,
      my: true,
      pos: makePos(12, 12),
      store: { [RESOURCE_KEANIUM]: 500, getFreeCapacity: () => 2500 },
      structureType: STRUCTURE_LAB
    } as any;
    const out = {
      cooldown: 0,
      id: "lab3",
      mineralType: RESOURCE_ZYNTHIUM_KEANITE,
      my: true,
      pos: makePos(12, 10),
      runReaction(a: any, b: any) {
        reactionsRun.push([a.id, b.id]);
        return OK;
      },
      store: { [RESOURCE_ZYNTHIUM_KEANITE]: 100, getFreeCapacity: () => 2900 },
      structureType: STRUCTURE_LAB
    } as any;

    const room: any = {
      find(type: number) {
        if (type === FIND_STRUCTURES) {
          return [i1, i2, out];
        }
        return [];
      },
      memory: { labCluster: { x: 10, y: 10 } },
      name: "W29S22",
      storage: { store: { [RESOURCE_ZYNTHIUM]: 1000, [RESOURCE_KEANIUM]: 1000 } },
      terminal: { store: {} }
    };

    new LabManager(room).run();
    assert.deepEqual(reactionsRun, [["lab1", "lab2"]]);
    assert.equal(room.memory.labPlan.output, RESOURCE_ZYNTHIUM_KEANITE);
  });
});
