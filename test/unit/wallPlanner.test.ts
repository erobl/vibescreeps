import "../../src/main";
import { assert } from "chai";
import { WallPlanner } from "../../src/managers/WallPlanner";

describe("WallPlanner.computeExitWallPlan", () => {
  before(() => {
    (global as any).TERRAIN_MASK_WALL = 1;
  });

  it("seals a north exit at y=2 with rampart gates in the center and no border leaks", () => {
    // All walls on borders except north exit at x=20..24, y=0
    const terrain = {
      get(x: number, y: number): number {
        if (y === 0 && x >= 20 && x <= 24) {
          return 0;
        }
        if (x === 0 || x === 49 || y === 0 || y === 49) {
          return 1;
        }
        return 0;
      }
    };

    const tiles = WallPlanner.computeExitWallPlan(terrain);
    assert.isAbove(tiles.length, 0);
    // Every tile must be in legal buildable coordinates (2..47)
    for (const t of tiles) {
      assert.isAtLeast(t.x, 2);
      assert.isAtMost(t.x, 47);
      assert.isAtLeast(t.y, 2);
      assert.isAtMost(t.y, 47);
    }
    // Must cover x=18..26 at y=2 to block diagonal entry
    const coords = new Set(tiles.map(t => `${t.x},${t.y}`));
    for (let x = 18; x <= 26; x++) {
      assert.isTrue(coords.has(`${x},2`), `expected wall/rampart at (${x},2)`);
    }
    // Must include at least one rampart gate
    assert.isTrue(tiles.some(t => t.type === "rampart"));
  });

  it("min-cut chooses a narrow natural choke point instead of a wide border exit", () => {
    // Wide north exit (x=10..35, y=0) separated from base (25,25) by a horizontal rock wall at y=15 with a 2-tile choke at x=24..25
    const terrain = {
      get(x: number, y: number): number {
        if (y === 0 && x >= 10 && x <= 35) {
          return 0;
        }
        if (x === 0 || x === 49 || y === 0 || y === 49) {
          return 1;
        }
        if (y === 15 && (x < 24 || x > 25)) {
          return 1;
        }
        return 0;
      }
    };

    const tiles = WallPlanner.computeMinCutWallPlan(terrain, [{ pad: 3, x: 25, y: 25 }]);
    // Min-cut must pick the 2-tile choke at (24,15) & (25,15) instead of 28+ tiles along y=2!
    assert.equal(tiles.length, 2);
    const coords = new Set(tiles.map(t => `${t.x},${t.y}`));
    assert.isTrue(coords.has("24,15"));
    assert.isTrue(coords.has("25,15"));
  });

  it("min-cut walkable BFS padding does not bleed through solid terrain walls", () => {
    // Seed at (25,16) sits directly behind a solid rock wall at y=15 (with a 2-tile choke far away at x=10..11).
    // A naive rectangle of pad=2 would bleed through y=15 into (25,14) on the exit side!
    const terrain = {
      get(x: number, y: number): number {
        if (y === 0 && x >= 10 && x <= 35) {
          return 0;
        }
        if (x === 0 || x === 49 || y === 0 || y === 49) {
          return 1;
        }
        if (y === 15 && x !== 10 && x !== 11) {
          return 1;
        }
        return 0;
      }
    };

    const tiles = WallPlanner.computeMinCutWallPlan(terrain, [{ pad: 2, x: 25, y: 16 }]);
    assert.equal(tiles.length, 2);
    const coords = new Set(tiles.map(t => `${t.x},${t.y}`));
    assert.isTrue(coords.has("10,15"));
    assert.isTrue(coords.has("11,15"));
  });

  it("minimizes ramparts by routing nearby exits through a single shared gate", () => {
    // Two nearby north exits (x=18..21 and x=24..27 at y=0) separated by a 2-tile rock pillar.
    // Rock wall at y=15 has two 1-tile chokes (x=10 and x=22). Shortest path from (22,25) should
    // open ONLY 1 rampart at (22,15) and leave (10,15) as a solid zero-decay wall.
    const terrain = {
      get(x: number, y: number): number {
        if (y === 0 && ((x >= 18 && x <= 21) || (x >= 24 && x <= 27))) {
          return 0;
        }
        if (x === 0 || x === 49 || y === 0 || y === 49) {
          return 1;
        }
        if (y === 15 && x !== 10 && x !== 22) {
          return 1;
        }
        return 0;
      }
    };

    const tiles = WallPlanner.computeMinCutWallPlan(terrain, [{ pad: 3, x: 22, y: 25 }], { x: 22, y: 25 });
    const ramparts = tiles.filter(t => t.type === "rampart");
    const walls = tiles.filter(t => t.type === "wall");
    assert.equal(tiles.length, 2);
    assert.equal(ramparts.length, 1);
    assert.equal(walls.length, 1);
    assert.equal(ramparts[0].x, 22);
    assert.equal(ramparts[0].y, 15);
    assert.equal(walls[0].x, 10);
    assert.equal(walls[0].y, 15);
  });
});
