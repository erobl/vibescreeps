import "../../src/main";
import { getWallRepairTarget, pickTowerFocusTarget } from "../../src/managers/RoomManager";
import { assert } from "chai";

function makePos(x: number, y: number) {
  return {
    getRangeTo(other: { pos?: { x: number; y: number }; x?: number; y?: number }) {
      const ox = other.pos ? other.pos.x : (other.x as number);
      const oy = other.pos ? other.pos.y : (other.y as number);
      return Math.max(Math.abs(x - ox), Math.abs(y - oy));
    },
    x,
    y
  };
}

describe("PvP Defense (Wall Scaling & Tower Focus-Fire)", () => {
  before(() => {
    const g = global as any;
    g.RESOURCE_ENERGY = "energy";
    g.HEAL = "heal";
    g.ATTACK = "attack";
    g.WORK = "work";
  });

  it("scales wall HP targets dynamically by RCL and Storage energy", () => {
    const mkRoom = (rcl: number, storageEnergy: number) =>
      ({
        controller: { level: rcl },
        storage: { store: { energy: storageEnergy } }
      }) as any;

    assert.equal(getWallRepairTarget(mkRoom(4, 200000)), 50000);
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
});
