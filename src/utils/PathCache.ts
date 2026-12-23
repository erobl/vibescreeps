interface CachedMatrix {
  matrix: CostMatrix;
  tick: number;
}

interface CreepPathEntry {
  destKey: string;
  path: RoomPosition[];
  idx: number;
  createdAt: number;
}

interface RouteEntry {
  path: RoomPosition[];
  tick: number;
}

interface MoveState {
  posKey: string;
  stuckTicks: number;
}

const COST_MATRIX_TTL = 50;
const ROUTE_CACHE_TTL = 500;
const MAX_ROUTE_ENTRIES = 1500;
const CREEP_PATH_TTL = 40;

/**
 * Global heap pathing & CostMatrix cache:
 * - Caches per-room `PathFinder.CostMatrix` on the V8 heap for 50 ticks.
 * - Stores active creep paths and stuck-detection state on the heap instead of `Memory`
 *   (eliminating `_move` JSON serialization overhead every tick).
 * - Shares static `from -> to` routes across creeps via an in-memory route table.
 */
export class PathCache {
  private static matrixCache = new Map<string, CachedMatrix>();
  private static creepPaths = new Map<string, CreepPathEntry>();
  private static routeCache = new Map<string, RouteEntry>();
  private static moveStates = new Map<string, MoveState>();
  private static lastCleanupTick = 0;

  public static moveTo(
    creep: Creep,
    target: RoomPosition | { pos: RoomPosition },
    range = 1,
    maxRooms?: number
  ): void {
    if (creep.fatigue > 0) {
      return;
    }

    const targetPos = "pos" in target ? target.pos : target;
    if (creep.pos.roomName === targetPos.roomName && creep.pos.inRangeTo(targetPos, range)) {
      this.creepPaths.delete(creep.name);
      return;
    }

    // Track stuckTicks on the heap instead of mutating Memory.creeps every tick
    const posKey = `${creep.pos.roomName}:${creep.pos.x},${creep.pos.y}`;
    const state = this.moveStates.get(creep.name);
    let stuckTicks = 0;
    if (state && state.posKey === posKey) {
      stuckTicks = state.stuckTicks + 1;
      state.stuckTicks = stuckTicks;
    } else {
      this.moveStates.set(creep.name, { posKey, stuckTicks: 0 });
    }

    // Graceful fallback for unit test environments where PathFinder is not mocked
    if (typeof PathFinder === "undefined" || typeof PathFinder.CostMatrix !== "function") {
      const isCrossRoom = targetPos.roomName !== creep.room.name;
      const shouldRepath = stuckTicks >= 2 && stuckTicks % 2 === 0;
      const opts: MoveToOpts = {
        ignoreCreeps: !shouldRepath,
        maxOps: isCrossRoom ? 8000 : 4000,
        range,
        reusePath: shouldRepath ? 5 : 20
      };
      if (maxRooms !== undefined) {
        opts.maxRooms = maxRooms;
      }
      creep.moveTo(target, opts);
      return;
    }

    // Periodic heap cleanup for dead creeps
    if (Game.time - this.lastCleanupTick >= 100) {
      this.cleanup();
    }

    const effectiveMaxRooms = maxRooms ?? 16;
    const destKey = `${targetPos.roomName}:${targetPos.x},${targetPos.y}:${range}:${effectiveMaxRooms}`;
    const avoidCreeps = stuckTicks >= 2;

    let entry = this.creepPaths.get(creep.name);
    if (
      !entry ||
      entry.destKey !== destKey ||
      avoidCreeps ||
      Game.time - entry.createdAt >= CREEP_PATH_TTL
    ) {
      entry = this.computeCreepPath(creep, targetPos, range, effectiveMaxRooms, destKey, avoidCreeps);
      if (!entry) {
        return;
      }
      this.creepPaths.set(creep.name, entry);
    }

    // Advance pointer if creep reached the current waypoint or auto-teleported across a room border
    const lookaheadEnd = Math.min(entry.path.length, entry.idx + 3);
    for (let i = entry.idx; i < lookaheadEnd; i++) {
      if (creep.pos.isEqualTo(entry.path[i])) {
        entry.idx = i + 1;
        break;
      }
    }

    if (entry.idx >= entry.path.length) {
      this.creepPaths.delete(creep.name);
      return;
    }

    const nextStep = entry.path[entry.idx];

    // Cross-room border step (e.g. starting on an exit tile and stepping into the adjacent room)
    if (nextStep.roomName !== creep.pos.roomName) {
      let exitDir: DirectionConstant | undefined;
      if (creep.pos.x === 0 && nextStep.x === 49) {
        exitDir = LEFT;
      } else if (creep.pos.x === 49 && nextStep.x === 0) {
        exitDir = RIGHT;
      } else if (creep.pos.y === 0 && nextStep.y === 49) {
        exitDir = TOP;
      } else if (creep.pos.y === 49 && nextStep.y === 0) {
        exitDir = BOTTOM;
      }
      if (exitDir) {
        creep.move(exitDir);
        return;
      }
      this.creepPaths.delete(creep.name);
      return;
    }

    if (!creep.pos.isNearTo(nextStep)) {
      const fresh = this.computeCreepPath(creep, targetPos, range, effectiveMaxRooms, destKey, avoidCreeps);
      if (!fresh || fresh.path.length === 0) {
        this.creepPaths.delete(creep.name);
        return;
      }
      this.creepPaths.set(creep.name, fresh);
      const first = fresh.path[0];
      if (first.roomName === creep.pos.roomName && creep.pos.isNearTo(first)) {
        creep.move(creep.pos.getDirectionTo(first));
      }
      return;
    }

    creep.move(creep.pos.getDirectionTo(nextStep));
  }

  public static getRoomCostMatrix(roomName: string, avoidCreeps: boolean): CostMatrix {
    const room = Game.rooms[roomName];
    let cached = this.matrixCache.get(roomName);
    if (!room) {
      return cached ? cached.matrix : new PathFinder.CostMatrix();
    }

    if (!cached || Game.time - cached.tick >= COST_MATRIX_TTL) {
      const matrix = new PathFinder.CostMatrix();
      const structures = room.find(FIND_STRUCTURES);
      for (const s of structures) {
        if (s.structureType === STRUCTURE_ROAD) {
          if (matrix.get(s.pos.x, s.pos.y) === 0) {
            matrix.set(s.pos.x, s.pos.y, 1);
          }
        } else if (
          s.structureType !== STRUCTURE_CONTAINER &&
          (s.structureType !== STRUCTURE_RAMPART || !(s.my || s.isPublic))
        ) {
          matrix.set(s.pos.x, s.pos.y, 255);
        }
      }
      // Owned construction sites for impassable structures (Terminal, Lab, Extension, etc.) block movement
      const mySites = room.find(FIND_MY_CONSTRUCTION_SITES);
      for (const site of mySites) {
        if (
          site.structureType !== STRUCTURE_ROAD &&
          site.structureType !== STRUCTURE_CONTAINER &&
          site.structureType !== STRUCTURE_RAMPART
        ) {
          matrix.set(site.pos.x, site.pos.y, 255);
        }
      }
      cached = { matrix, tick: Game.time };
      this.matrixCache.set(roomName, cached);
    }

    if (!avoidCreeps) {
      return cached.matrix;
    }

    const withCreeps = cached.matrix.clone();
    const creeps = room.find(FIND_CREEPS);
    for (const c of creeps) {
      withCreeps.set(c.pos.x, c.pos.y, 255);
    }
    return withCreeps;
  }

  public static clearAll(): void {
    this.matrixCache.clear();
    this.creepPaths.clear();
    this.routeCache.clear();
    this.moveStates.clear();
  }

  private static computeCreepPath(
    creep: Creep,
    targetPos: RoomPosition,
    range: number,
    maxRooms: number,
    destKey: string,
    avoidCreeps: boolean
  ): CreepPathEntry | undefined {
    const routeKey = `${creep.pos.roomName}:${creep.pos.x},${creep.pos.y}->${destKey}`;

    if (!avoidCreeps) {
      const cachedRoute = this.routeCache.get(routeKey);
      if (cachedRoute && Game.time - cachedRoute.tick < ROUTE_CACHE_TTL) {
        return { createdAt: Game.time, destKey, idx: 0, path: cachedRoute.path };
      }
    }

    const isCrossRoom = targetPos.roomName !== creep.room.name;
    const result = PathFinder.search(
      creep.pos,
      { pos: targetPos, range },
      {
        maxOps: isCrossRoom ? 8000 : 4000,
        maxRooms,
        plainCost: 2,
        roomCallback: (roomName: string) => this.getRoomCostMatrix(roomName, avoidCreeps && roomName === creep.room.name),
        swampCost: 10
      }
    );

    if (result.path.length === 0) {
      return undefined;
    }

    if (!avoidCreeps && !result.incomplete) {
      if (this.routeCache.size >= MAX_ROUTE_ENTRIES) {
        const oldestKey = this.routeCache.keys().next().value as string | undefined;
        if (oldestKey) {
          this.routeCache.delete(oldestKey);
        }
      }
      this.routeCache.set(routeKey, { path: result.path, tick: Game.time });
    }

    return { createdAt: Game.time, destKey, idx: 0, path: result.path };
  }

  private static cleanup(): void {
    this.lastCleanupTick = Game.time;
    for (const name of this.creepPaths.keys()) {
      if (!Game.creeps[name]) {
        this.creepPaths.delete(name);
      }
    }
    for (const name of this.moveStates.keys()) {
      if (!Game.creeps[name]) {
        this.moveStates.delete(name);
      }
    }
    for (const [key, entry] of this.routeCache.entries()) {
      if (Game.time - entry.tick >= ROUTE_CACHE_TTL) {
        this.routeCache.delete(key);
      }
    }
  }
}
