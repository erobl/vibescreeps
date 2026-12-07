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
});
