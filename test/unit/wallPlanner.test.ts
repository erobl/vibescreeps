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

    const tiles = WallPlanner.computeMinCutWallPlan(terrain, [{ x1: 22, x2: 28, y1: 22, y2: 28 }]);
    // Min-cut must pick the 2-tile choke at (24,15) & (25,15) instead of 28+ tiles along y=2!
    assert.equal(tiles.length, 2);
    const coords = new Set(tiles.map(t => `${t.x},${t.y}`));
    assert.isTrue(coords.has("24,15"));
    assert.isTrue(coords.has("25,15"));
  });
});
