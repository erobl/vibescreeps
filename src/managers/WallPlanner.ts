export interface WallPlanTile {
  x: number;
  y: number;
  type: "wall" | "rampart";
}

export interface RoomWallPlan {
  tiles: WallPlanTile[];
  buildEnabled: boolean;
  computedAt: number;
}

const MAX_WALL_SITES = 5;

/**
 * Computes an airtight exit-perimeter wall & rampart plan (2 tiles inward from every room exit)
 * using a 2-step exit flood-fill, stores it in RoomMemory, renders a lightweight preview,
 * and builds the planned walls/ramparts when enabled.
 */
export class WallPlanner {
  private room: Room;

  public constructor(room: Room) {
    this.room = room;
  }

  public ensurePlan(): RoomWallPlan {
    if (this.room.memory.wallPlan && Array.isArray(this.room.memory.wallPlan.tiles)) {
      return this.room.memory.wallPlan;
    }

    const terrain = this.room.getTerrain();
    const tiles = WallPlanner.computeExitWallPlan(terrain);

    // Promote any planned tile that already has a road to a rampart gate
    const roads = this.room.find(FIND_STRUCTURES, { filter: s => s.structureType === STRUCTURE_ROAD });
    const roadKeys = new Set(roads.map(r => r.pos.y * 50 + r.pos.x));
    for (const tile of tiles) {
      if (roadKeys.has(tile.y * 50 + tile.x)) {
        tile.type = "rampart";
      }
    }

    const plan: RoomWallPlan = {
      buildEnabled: false,
      computedAt: Game.time,
      tiles
    };
    this.room.memory.wallPlan = plan;
    return plan;
  }

  public run(): void {
    const plan = this.ensurePlan();
    if (!plan.buildEnabled) {
      return;
    }

    const rcl = this.room.controller ? this.room.controller.level : 0;
    if (rcl < 2) {
      return;
    }

    let activeSites = this.room.find(FIND_CONSTRUCTION_SITES).length;
    if (activeSites >= MAX_WALL_SITES) {
      return;
    }

    for (const tile of plan.tiles) {
      if (activeSites >= MAX_WALL_SITES) {
        break;
      }

      const structureType = tile.type === "rampart" ? STRUCTURE_RAMPART : STRUCTURE_WALL;
      const existing = this.room.lookForAt(LOOK_STRUCTURES, tile.x, tile.y);
      if (existing.some(s => s.structureType === STRUCTURE_WALL || s.structureType === STRUCTURE_RAMPART)) {
        continue;
      }

      const existingSites = this.room.lookForAt(LOOK_CONSTRUCTION_SITES, tile.x, tile.y);
      if (existingSites.length > 0) {
        continue;
      }

      if (this.room.createConstructionSite(tile.x, tile.y, structureType) === OK) {
        activeSites += 1;
      }
    }
  }

  public drawPreview(): void {
    const plan = this.room.memory.wallPlan;
    if (!plan || plan.tiles.length === 0) {
      return;
    }

    const visual = this.room.visual;
    for (const tile of plan.tiles) {
      const color = tile.type === "rampart" ? "#00ff88" : "#4488ff";
      visual.rect(tile.x - 0.4, tile.y - 0.4, 0.8, 0.8, {
        fill: "transparent",
        opacity: plan.buildEnabled ? 0.25 : 0.45,
        stroke: color,
        strokeWidth: 0.08
      });
    }
  }

  /**
   * Pure 2-step BFS from all walkable border exit tiles (x=0, x=49, y=0, y=49).
   * Every walkable tile at exact Chebyshev distance 2 from an exit forms a mathematically airtight perimeter
   * inside legal buildable coordinates (2..47). Contiguous segments get a center rampart gate.
   */
  public static computeExitWallPlan(terrain: { get(x: number, y: number): number }): WallPlanTile[] {
    const isWalkable = (x: number, y: number): boolean => terrain.get(x, y) !== TERRAIN_MASK_WALL;

    const dist = new Int8Array(2500).fill(-1);
    const queue: number[] = [];

    // Seed distance 0 with all walkable exit tiles on room borders
    for (let i = 0; i < 50; i++) {
      const borderCoords: [number, number][] = [
        [i, 0],
        [i, 49],
        [0, i],
        [49, i]
      ];
      for (const [bx, by] of borderCoords) {
        const key = by * 50 + bx;
        if (dist[key] === -1 && isWalkable(bx, by)) {
          dist[key] = 0;
          queue.push(key);
        }
      }
    }

    // Expand 2 steps inward (8-directional Chebyshev distance)
    let head = 0;
    const rawWallKeys = new Set<number>();
    while (head < queue.length) {
      const currKey = queue[head++];
      const currDist = dist[currKey];
      if (currDist >= 2) {
        continue;
      }

      const cx = currKey % 50;
      const cy = Math.floor(currKey / 50);

      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          if (dx === 0 && dy === 0) {
            continue;
          }
          const nx = cx + dx;
          const ny = cy + dy;
          if (nx < 0 || nx > 49 || ny < 0 || ny > 49) {
            continue;
          }
          const nKey = ny * 50 + nx;
          if (dist[nKey] !== -1 || !isWalkable(nx, ny)) {
            continue;
          }
          const nextDist = currDist + 1;
          dist[nKey] = nextDist;
          if (nextDist === 2 && nx >= 2 && nx <= 47 && ny >= 2 && ny <= 47) {
            rawWallKeys.add(nKey);
          } else if (nextDist < 2) {
            queue.push(nKey);
          }
        }
      }
    }

    // Group connected wall tiles into segments so each exit segment gets a rampart gate in the middle
    const visited = new Set<number>();
    const result: WallPlanTile[] = [];

    for (const startKey of rawWallKeys) {
      if (visited.has(startKey)) {
        continue;
      }

      const segment: { x: number; y: number }[] = [];
      const segQueue: number[] = [startKey];
      visited.add(startKey);

      let sHead = 0;
      while (sHead < segQueue.length) {
        const k = segQueue[sHead++];
        const x = k % 50;
        const y = Math.floor(k / 50);
        segment.push({ x, y });

        for (let dx = -1; dx <= 1; dx++) {
          for (let dy = -1; dy <= 1; dy++) {
            if (dx === 0 && dy === 0) {
              continue;
            }
            const nx = x + dx;
            const ny = y + dy;
            const nKey = ny * 50 + nx;
            if (rawWallKeys.has(nKey) && !visited.has(nKey)) {
              visited.add(nKey);
              segQueue.push(nKey);
            }
          }
        }
      }

      segment.sort((a, b) => a.x - b.x || a.y - b.y);
      const midIdx = Math.floor(segment.length / 2);

      for (let i = 0; i < segment.length; i++) {
        // Place a rampart gate at the midpoint (and 2nd gate for wide segments >= 8 tiles)
        const isGate = i === midIdx || (segment.length >= 8 && i === midIdx - 1);
        result.push({
          type: isGate ? "rampart" : "wall",
          x: segment[i].x,
          y: segment[i].y
        });
      }
    }

    return result;
  }
}
