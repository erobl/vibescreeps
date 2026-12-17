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

interface FlowEdge {
  to: number;
  rev: number;
  cap: number;
}

const MAX_WALL_SITES = 5;
const INF = 1e6;

/**
 * Computes a tight, airtight Minimum-Cut (Dinic max-flow) wall & rampart perimeter
 * that uses natural terrain choke points to enclose the room's base structures,
 * stores it in RoomMemory, previews it via RoomVisual, and builds it when enabled.
 */
export class WallPlanner {
  private room: Room;

  public constructor(room: Room) {
    this.room = room;
  }

  public ensurePlan(): RoomWallPlan | null {
    if (this.room.memory.wallPlan && Array.isArray(this.room.memory.wallPlan.tiles)) {
      return this.room.memory.wallPlan;
    }

    const hasSpawnOrSite =
      this.room.find(FIND_MY_SPAWNS).length > 0 ||
      this.room.find(FIND_CONSTRUCTION_SITES, { filter: s => s.structureType === STRUCTURE_SPAWN }).length > 0;
    if (!hasSpawnOrSite) {
      return null;
    }

    const terrain = this.room.getTerrain();
    const protectedSeeds = this.getProtectedSeeds();
    const roads = this.room.find(FIND_STRUCTURES, { filter: s => s.structureType === STRUCTURE_ROAD });
    const roadKeys = new Set(roads.map(r => r.pos.y * 50 + r.pos.x));
    const spawns = this.room.find(FIND_MY_SPAWNS);
    const spawnSites = this.room.find(FIND_CONSTRUCTION_SITES, { filter: s => s.structureType === STRUCTURE_SPAWN });
    const origin =
      spawns.length > 0
        ? { x: spawns[0].pos.x, y: spawns[0].pos.y }
        : spawnSites.length > 0
          ? { x: spawnSites[0].pos.x, y: spawnSites[0].pos.y }
          : undefined;

    const tiles =
      protectedSeeds.length > 0
        ? WallPlanner.computeMinCutWallPlan(terrain, protectedSeeds, origin, roadKeys)
        : WallPlanner.computeExitWallPlan(terrain);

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
    if (!plan || !plan.buildEnabled) {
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

      const existing = this.room.lookForAt(LOOK_STRUCTURES, tile.x, tile.y);
      if (existing.some(s => s.structureType === STRUCTURE_WALL || s.structureType === STRUCTURE_RAMPART)) {
        continue;
      }

      const hasRoad = existing.some(s => s.structureType === STRUCTURE_ROAD);
      const structureType = tile.type === "rampart" || hasRoad ? STRUCTURE_RAMPART : STRUCTURE_WALL;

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
   * Collects protected seed points around core base structures & sites (spawns get a 10-tile
   * walkable base-footprint pad so new rooms reserve plenty of unified build space),
   * plus controller, sources, and minerals.
   */
  private getProtectedSeeds(): { x: number; y: number; pad: number }[] {
    const seeds: { x: number; y: number; pad: number }[] = [];
    const isCoreType = (t: StructureConstant): boolean =>
      t === STRUCTURE_SPAWN ||
      t === STRUCTURE_STORAGE ||
      t === STRUCTURE_TOWER ||
      t === STRUCTURE_EXTENSION ||
      t === STRUCTURE_LINK ||
      t === STRUCTURE_TERMINAL;

    const myStructs = this.room.find(FIND_MY_STRUCTURES);
    for (const s of myStructs) {
      if (isCoreType(s.structureType)) {
        seeds.push({ pad: s.structureType === STRUCTURE_SPAWN ? 10 : 3, x: s.pos.x, y: s.pos.y });
      }
    }

    const mySites = this.room.find(FIND_MY_CONSTRUCTION_SITES);
    for (const site of mySites) {
      if (isCoreType(site.structureType)) {
        seeds.push({ pad: site.structureType === STRUCTURE_SPAWN ? 10 : 3, x: site.pos.x, y: site.pos.y });
      }
    }

    if (this.room.controller) {
      seeds.push({ pad: 2, x: this.room.controller.pos.x, y: this.room.controller.pos.y });
    }

    const sources = this.room.find(FIND_SOURCES);
    for (const src of sources) {
      seeds.push({ pad: 2, x: src.pos.x, y: src.pos.y });
    }

    const minerals = this.room.find(FIND_MINERALS);
    for (const min of minerals) {
      seeds.push({ pad: 2, x: min.pos.x, y: min.pos.y });
    }

    return seeds;
  }

  /**
   * Dinic's Max-Flow Minimum-Cut on the 50x50 room grid.
   * Objective: minimize the total number of buildable wall/rampart tiles (capacity 1 each)
   * separating all walkable-padded protected seeds from all room exits, breaking ties in favor
   * of the cut closest to the base (smallest enclosed area).
   */
  public static computeMinCutWallPlan(
    terrain: { get(x: number, y: number): number },
    protectedSeeds: { x: number; y: number; pad: number }[],
    origin?: { x: number; y: number },
    roadKeys?: Set<number>
  ): WallPlanTile[] {
    // Tile states: 0 = unbuildable/wall, 1 = normal buildable, 2 = protected (cannot be cut), 3 = exit zone (sink)
    const grid = new Uint8Array(2500);
    for (let y = 0; y < 50; y++) {
      for (let x = 0; x < 50; x++) {
        if (terrain.get(x, y) !== TERRAIN_MASK_WALL) {
          grid[y * 50 + x] = 1;
        }
      }
    }

    // Mark exit-zone tiles (border exits + 1 tile inward, which are illegal for walls) as sink (3)
    for (let i = 0; i < 50; i++) {
      const borderCoords: [number, number][] = [
        [i, 0],
        [i, 49],
        [0, i],
        [49, i]
      ];
      for (const [bx, by] of borderCoords) {
        if (grid[by * 50 + bx] === 0) {
          continue;
        }
        grid[by * 50 + bx] = 3;
        for (let dx = -1; dx <= 1; dx++) {
          for (let dy = -1; dy <= 1; dy++) {
            const nx = bx + dx;
            const ny = by + dy;
            if (nx >= 0 && nx < 50 && ny >= 0 && ny < 50 && grid[ny * 50 + nx] !== 0) {
              grid[ny * 50 + nx] = 3;
            }
          }
        }
      }
    }

    // Mark protected core tiles (2) via walkable BFS from each seed so protection never bleeds through walls
    // or directly touches the exit sink (3), which would create an uncuttable INF path through the exit.
    const isAdjacentToSink = (x: number, y: number): boolean => {
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          if (dx === 0 && dy === 0) {
            continue;
          }
          const nx = x + dx;
          const ny = y + dy;
          if (nx >= 0 && nx < 50 && ny >= 0 && ny < 50 && grid[ny * 50 + nx] === 3) {
            return true;
          }
        }
      }
      return false;
    };

    for (const seed of protectedSeeds) {
      const dist = new Int8Array(2500).fill(-1);
      const startKey = seed.y * 50 + seed.x;
      dist[startKey] = 0;
      const sq: number[] = [startKey];
      let sHead = 0;

      while (sHead < sq.length) {
        const k = sq[sHead++];
        const d = dist[k];
        const cx = k % 50;
        const cy = Math.floor(k / 50);
        if (grid[k] === 1) {
          if (isAdjacentToSink(cx, cy)) {
            continue;
          }
          grid[k] = 2;
        }
        if (d >= seed.pad) {
          continue;
        }
        for (let dx = -1; dx <= 1; dx++) {
          for (let dy = -1; dy <= 1; dy++) {
            if (dx === 0 && dy === 0) {
              continue;
            }
            const nx = cx + dx;
            const ny = cy + dy;
            if (nx < 2 || nx > 47 || ny < 2 || ny > 47) {
              continue;
            }
            const nk = ny * 50 + nx;
            if (dist[nk] === -1 && grid[nk] !== 0 && grid[nk] !== 3) {
              dist[nk] = d + 1;
              sq.push(nk);
            }
          }
        }
      }
    }

    // Connect every protected seed to the origin (Spawn) via walkable shortest paths (staying off sink-adjacent tiles)
    // so all protected objectives belong to ONE single connected interior component (never split into separate walled islands).
    const hubOrigin = origin ?? (protectedSeeds.length > 0 ? { x: protectedSeeds[0].x, y: protectedSeeds[0].y } : undefined);
    if (hubOrigin && protectedSeeds.length > 1) {
      const originKey = hubOrigin.y * 50 + hubOrigin.x;
      const parent = new Int16Array(2500).fill(-1);
      parent[originKey] = originKey;
      const pq: number[] = [originKey];
      let pHead = 0;

      while (pHead < pq.length) {
        const k = pq[pHead++];
        const cx = k % 50;
        const cy = Math.floor(k / 50);
        for (let dx = -1; dx <= 1; dx++) {
          for (let dy = -1; dy <= 1; dy++) {
            if (dx === 0 && dy === 0) {
              continue;
            }
            const nx = cx + dx;
            const ny = cy + dy;
            if (nx < 2 || nx > 47 || ny < 2 || ny > 47) {
              continue;
            }
            const nk = ny * 50 + nx;
            if (parent[nk] !== -1 || grid[nk] === 0 || grid[nk] === 3) {
              continue;
            }
            if (grid[nk] === 1 && isAdjacentToSink(nx, ny)) {
              continue;
            }
            parent[nk] = k;
            pq.push(nk);
          }
        }
      }

      for (const seed of protectedSeeds) {
        let cur = seed.y * 50 + seed.x;
        if (parent[cur] === -1) {
          // Sources, Controllers, and Minerals sit on TERRAIN_MASK_WALL tiles (grid === 0),
          // so start the trace from any reachable walkable neighbor of the seed.
          for (let dx = -1; dx <= 1 && parent[cur] === -1; dx++) {
            for (let dy = -1; dy <= 1; dy++) {
              const nx = seed.x + dx;
              const ny = seed.y + dy;
              if (nx >= 2 && nx <= 47 && ny >= 2 && ny <= 47) {
                const nk = ny * 50 + nx;
                if (parent[nk] !== -1) {
                  cur = nk;
                  break;
                }
              }
            }
          }
        }
        if (parent[cur] === -1) {
          continue;
        }
        while (cur !== originKey && cur !== -1) {
          const cx = cur % 50;
          const cy = Math.floor(cur / 50);
          for (let dx = -1; dx <= 1; dx++) {
            for (let dy = -1; dy <= 1; dy++) {
              const nx = cx + dx;
              const ny = cy + dy;
              if (nx < 2 || nx > 47 || ny < 2 || ny > 47) {
                continue;
              }
              const nk = ny * 50 + nx;
              if (grid[nk] === 1 && !isAdjacentToSink(nx, ny)) {
                grid[nk] = 2;
              }
            }
          }
          cur = parent[cur];
        }
      }
    }

    // Vertex-splitting graph: node 0..2499 = in(x,y), 2500..4999 = out(x,y), SOURCE = 5000, SINK = 5001
    const SOURCE = 5000;
    const SINK = 5001;
    const adj: FlowEdge[][] = Array.from({ length: 5002 }, () => []);

    const addEdge = (u: number, v: number, cap: number): void => {
      const fwd: FlowEdge = { cap, rev: adj[v].length, to: v };
      const bwd: FlowEdge = { cap: 0, rev: adj[u].length, to: u };
      adj[u].push(fwd);
      adj[v].push(bwd);
    };

    for (let y = 0; y < 50; y++) {
      for (let x = 0; x < 50; x++) {
        const idx = y * 50 + x;
        const state = grid[idx];
        if (state === 0) {
          continue;
        }

        const inNode = idx;
        const outNode = idx + 2500;

        if (state === 2) {
          addEdge(SOURCE, inNode, INF);
          addEdge(inNode, outNode, INF);
        } else if (state === 3) {
          addEdge(inNode, outNode, INF);
          addEdge(outNode, SINK, INF);
        } else {
          // Capacity 10 normally, 11 on existing roads so equal-width cuts automatically shift off roads
          const tileCap = roadKeys && roadKeys.has(idx) ? 11 : 10;
          addEdge(inNode, outNode, tileCap);
        }

        for (let dx = -1; dx <= 1; dx++) {
          for (let dy = -1; dy <= 1; dy++) {
            if (dx === 0 && dy === 0) {
              continue;
            }
            const nx = x + dx;
            const ny = y + dy;
            if (nx < 0 || nx >= 50 || ny < 0 || ny >= 50) {
              continue;
            }
            const nIdx = ny * 50 + nx;
            if (grid[nIdx] !== 0) {
              addEdge(outNode, nIdx, INF);
            }
          }
        }
      }
    }

    // Dinic's max-flow
    const level = new Int32Array(5002);
    const bfs = (): boolean => {
      level.fill(-1);
      const q: number[] = [SOURCE];
      level[SOURCE] = 0;
      let head = 0;
      while (head < q.length) {
        const u = q[head++];
        for (const e of adj[u]) {
          if (e.cap > 0 && level[e.to] === -1) {
            level[e.to] = level[u] + 1;
            if (e.to === SINK) {
              return true;
            }
            q.push(e.to);
          }
        }
      }
      return level[SINK] !== -1;
    };

    const ptr = new Int32Array(5002);
    const dfs = (u: number, pushed: number): number => {
      if (u === SINK || pushed === 0) {
        return pushed;
      }
      for (; ptr[u] < adj[u].length; ptr[u]++) {
        const e = adj[u][ptr[u]];
        if (e.cap > 0 && level[e.to] === level[u] + 1) {
          const tr = dfs(e.to, Math.min(pushed, e.cap));
          if (tr > 0) {
            e.cap -= tr;
            adj[e.to][e.rev].cap += tr;
            return tr;
          }
        }
      }
      return 0;
    };

    while (bfs()) {
      ptr.fill(0);
      while (dfs(SOURCE, INF) > 0) {
        // saturate blocking flow
      }
    }

    // Extract min-cut: tiles where inNode is reachable from SOURCE in residual graph, but outNode is not
    const reachable = new Uint8Array(5002);
    const rq: number[] = [SOURCE];
    reachable[SOURCE] = 1;
    let rHead = 0;
    while (rHead < rq.length) {
      const u = rq[rHead++];
      for (const e of adj[u]) {
        if (e.cap > 0 && reachable[e.to] === 0) {
          reachable[e.to] = 1;
          rq.push(e.to);
        }
      }
    }

    const cutKeys = new Set<number>();
    for (let idx = 0; idx < 2500; idx++) {
      if (grid[idx] === 1 && reachable[idx] === 1 && reachable[idx + 2500] === 0) {
        cutKeys.add(idx);
      }
    }

    const pathOrigin = origin ?? (protectedSeeds.length > 0 ? protectedSeeds[0] : undefined);
    if (!pathOrigin) {
      return WallPlanner.segmentAndAddGates(cutKeys);
    }

    return WallPlanner.selectMinimumRamparts(terrain, cutKeys, pathOrigin, roadKeys);
  }

  /**
   * Selects the minimum set of rampart gates from the min-cut tiles so every contiguous
   * border exit is reachable via the shortest path from the spawn (preferring existing roads
   * and reusing already-opened ramparts whenever the detour is small).
   */
  private static selectMinimumRamparts(
    terrain: { get(x: number, y: number): number },
    cutKeys: Set<number>,
    origin: { x: number; y: number },
    roadKeys?: Set<number>
  ): WallPlanTile[] {
    const RAMPART_PENALTY = 16; // ~8 plain tiles of detour budget to reuse an existing gate

    // Group contiguous walkable border exit runs across all 4 room edges
    const exitGroups: number[][] = [];
    const edges: [number, number][][] = [
      Array.from({ length: 50 }, (_, x) => [x, 0] as [number, number]),
      Array.from({ length: 50 }, (_, x) => [x, 49] as [number, number]),
      Array.from({ length: 50 }, (_, y) => [0, y] as [number, number]),
      Array.from({ length: 50 }, (_, y) => [49, y] as [number, number])
    ];

    for (const edge of edges) {
      let currentGroup: number[] = [];
      for (const [ex, ey] of edge) {
        if (terrain.get(ex, ey) !== TERRAIN_MASK_WALL) {
          currentGroup.push(ey * 50 + ex);
        } else if (currentGroup.length > 0) {
          exitGroups.push(currentGroup);
          currentGroup = [];
        }
      }
      if (currentGroup.length > 0) {
        exitGroups.push(currentGroup);
      }
    }

    const chosenRamparts = new Set<number>();
    const originKey = origin.y * 50 + origin.x;

    for (const group of exitGroups) {
      const targetSet = new Set<number>(group);
      const dist = new Int32Array(2500).fill(INF);
      const prev = new Int32Array(2500).fill(-1);
      dist[originKey] = 0;

      const heap: [number, number][] = [[0, originKey]];
      const heapPush = (d: number, u: number): void => {
        heap.push([d, u]);
        let idx = heap.length - 1;
        while (idx > 0) {
          const parent = Math.floor((idx - 1) / 2);
          if (heap[parent][0] <= heap[idx][0]) {
            break;
          }
          const tmp = heap[parent];
          heap[parent] = heap[idx];
          heap[idx] = tmp;
          idx = parent;
        }
      };

      const heapPop = (): [number, number] => {
        const top = heap[0];
        const last = heap.pop();
        if (last && heap.length > 0) {
          heap[0] = last;
          let idx = 0;
          let sifting = true;
          while (sifting) {
            const left = 2 * idx + 1;
            const right = 2 * idx + 2;
            let smallest = idx;
            if (left < heap.length && heap[left][0] < heap[smallest][0]) {
              smallest = left;
            }
            if (right < heap.length && heap[right][0] < heap[smallest][0]) {
              smallest = right;
            }
            if (smallest === idx) {
              sifting = false;
            } else {
              const tmp = heap[idx];
              heap[idx] = heap[smallest];
              heap[smallest] = tmp;
              idx = smallest;
            }
          }
        }
        return top;
      };

      let reachedTarget = -1;
      while (heap.length > 0) {
        const [curDist, u] = heapPop();
        if (curDist > dist[u]) {
          continue;
        }
        if (targetSet.has(u)) {
          reachedTarget = u;
          break;
        }

        const ux = u % 50;
        const uy = Math.floor(u / 50);
        for (let dx = -1; dx <= 1; dx++) {
          for (let dy = -1; dy <= 1; dy++) {
            if (dx === 0 && dy === 0) {
              continue;
            }
            const nx = ux + dx;
            const ny = uy + dy;
            if (nx < 0 || nx > 49 || ny < 0 || ny > 49) {
              continue;
            }
            const tVal = terrain.get(nx, ny);
            if (tVal === TERRAIN_MASK_WALL) {
              continue;
            }
            const nk = ny * 50 + nx;
            let stepCost = roadKeys && roadKeys.has(nk) ? 1 : tVal === 2 ? 10 : 2;
            if (cutKeys.has(nk) && !chosenRamparts.has(nk)) {
              stepCost += RAMPART_PENALTY;
            }
            const nextDist = curDist + stepCost;
            if (nextDist < dist[nk]) {
              dist[nk] = nextDist;
              prev[nk] = u;
              heapPush(nextDist, nk);
            }
          }
        }
      }

      if (reachedTarget !== -1) {
        let trace = reachedTarget;
        while (trace !== -1) {
          if (cutKeys.has(trace)) {
            chosenRamparts.add(trace);
          }
          trace = prev[trace];
        }
      }
    }

    const tiles: WallPlanTile[] = [];
    for (const key of cutKeys) {
      tiles.push({
        type: chosenRamparts.has(key) ? "rampart" : "wall",
        x: key % 50,
        y: Math.floor(key / 50)
      });
    }
    tiles.sort((a, b) => a.x - b.x || a.y - b.y);
    return tiles;
  }

  /**
   * Fallback 2-step exit BFS when no structures exist yet.
   */
  public static computeExitWallPlan(terrain: { get(x: number, y: number): number }): WallPlanTile[] {
    const isWalkable = (x: number, y: number): boolean => terrain.get(x, y) !== TERRAIN_MASK_WALL;
    const dist = new Int8Array(2500).fill(-1);
    const queue: number[] = [];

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

    return WallPlanner.segmentAndAddGates(rawWallKeys);
  }

  private static segmentAndAddGates(wallKeys: Set<number>): WallPlanTile[] {
    const visited = new Set<number>();
    const result: WallPlanTile[] = [];

    for (const startKey of wallKeys) {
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
            if (wallKeys.has(nKey) && !visited.has(nKey)) {
              visited.add(nKey);
              segQueue.push(nKey);
            }
          }
        }
      }

      segment.sort((a, b) => a.x - b.x || a.y - b.y);
      const midIdx = Math.floor(segment.length / 2);

      for (let i = 0; i < segment.length; i++) {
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
