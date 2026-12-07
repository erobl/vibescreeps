const PLAN_INTERVAL = 50;
const MAX_CONCURRENT_SITES = 5;

export class RoomPlanner {
  private room: Room;

  public constructor(room: Room) {
    this.room = room;
  }

  public run(): void {
    const lastPlanned = this.room.memory.lastPlannedTick;
    if (lastPlanned !== undefined && Game.time - lastPlanned < PLAN_INTERVAL) {
      return;
    }
    this.room.memory.lastPlannedTick = Game.time;

    const controller = this.room.controller;
    if (!controller || !controller.my) {
      return;
    }

    const spawns = this.room.find(FIND_MY_SPAWNS);
    if (spawns.length === 0) {
      this.planInitialSpawn(controller);
      return;
    }
    const spawn = spawns[0];
    const rcl = controller.level;

    let activeSites = this.room.find(FIND_CONSTRUCTION_SITES).length;
    if (activeSites >= MAX_CONCURRENT_SITES) {
      return;
    }

    // 1. Source containers (RCL 1+)
    activeSites = this.planSourceContainers(spawn, activeSites);
    if (activeSites >= MAX_CONCURRENT_SITES) {
      return;
    }

    // 2. Links (RCL 5+): Controller Link -> Storage Link -> Source Links (build early to free up haulers)
    if (rcl >= 5) {
      activeSites = this.planLinks(spawn, controller, rcl, activeSites);
      if (activeSites >= MAX_CONCURRENT_SITES) {
        return;
      }
    }

    // 3. Extensions (RCL 2+)
    if (rcl >= 2) {
      activeSites = this.planCheckerboardStructures(
        spawn,
        STRUCTURE_EXTENSION,
        CONTROLLER_STRUCTURES[STRUCTURE_EXTENSION][rcl],
        activeSites
      );
      if (activeSites >= MAX_CONCURRENT_SITES) {
        return;
      }
    }

    // 4. Towers (RCL 3+)
    if (rcl >= 3) {
      activeSites = this.planCheckerboardStructures(
        spawn,
        STRUCTURE_TOWER,
        CONTROLLER_STRUCTURES[STRUCTURE_TOWER][rcl],
        activeSites
      );
      if (activeSites >= MAX_CONCURRENT_SITES) {
        return;
      }
    }

    // 5. Controller container (RCL 2+)
    if (rcl >= 2) {
      activeSites = this.planControllerContainer(spawn, controller, activeSites);
      if (activeSites >= MAX_CONCURRENT_SITES) {
        return;
      }
    }

    // 6. Storage (RCL 4+)
    if (rcl >= 4) {
      activeSites = this.planCheckerboardStructures(
        spawn,
        STRUCTURE_STORAGE,
        CONTROLLER_STRUCTURES[STRUCTURE_STORAGE][rcl],
        activeSites
      );
      if (activeSites >= MAX_CONCURRENT_SITES) {
        return;
      }
    }

    // 7. Roads from spawn to sources and controller (RCL 2+)
    if (rcl >= 2) {
      this.planCoreRoads(spawn, controller, activeSites);
    }
  }

  private planInitialSpawn(controller: StructureController): void {
    const existingSpawnSite = this.room.find(FIND_CONSTRUCTION_SITES, {
      filter: s => s.structureType === STRUCTURE_SPAWN
    });
    if (existingSpawnSite.length > 0) {
      return;
    }

    const sources = this.room.find(FIND_SOURCES);
    const points: RoomPosition[] = [...sources.map(s => s.pos), controller.pos];
    const centerX = Math.round(points.reduce((sum, p) => sum + p.x, 0) / points.length);
    const centerY = Math.round(points.reduce((sum, p) => sum + p.y, 0) / points.length);
    const terrain = this.room.getTerrain();

    let bestX = -1;
    let bestY = -1;
    let bestScore = Number.MAX_SAFE_INTEGER;

    for (let radius = 0; radius <= 12; radius++) {
      for (let dx = -radius; dx <= radius; dx++) {
        for (let dy = -radius; dy <= radius; dy++) {
          if (Math.max(Math.abs(dx), Math.abs(dy)) !== radius) {
            continue;
          }
          const x = centerX + dx;
          const y = centerY + dy;
          if (x < 6 || x > 43 || y < 6 || y > 43) {
            continue;
          }
          if (!this.isBuildableTile(x, y, true)) {
            continue;
          }
          if (sources.some(s => s.pos.inRangeTo(x, y, 3)) || controller.pos.inRangeTo(x, y, 3)) {
            continue;
          }
          // Require wide open space (all 8 neighbors walkable) so base has plenty of room
          if (this.countWalkableNeighbors(x, y, terrain) < 8) {
            continue;
          }
          const score =
            sources.reduce((sum, s) => sum + s.pos.getRangeTo(x, y), 0) * 2 + controller.pos.getRangeTo(x, y);
          if (score < bestScore) {
            bestScore = score;
            bestX = x;
            bestY = y;
          }
        }
      }
      if (bestX !== -1) {
        break;
      }
    }

    if (bestX !== -1) {
      const spawnIndex = Object.keys(Game.spawns).length + 1;
      const spawnName = `Spawn${spawnIndex}_${this.room.name}`;
      this.room.createConstructionSite(bestX, bestY, STRUCTURE_SPAWN, spawnName);
    }
  }

  private planSourceContainers(spawn: StructureSpawn, activeSites: number): number {
    let sites = activeSites;
    const sources = this.room.find(FIND_SOURCES);

    for (const source of sources) {
      if (sites >= MAX_CONCURRENT_SITES) {
        break;
      }

      const existingContainer = source.pos.findInRange(FIND_STRUCTURES, 1, {
        filter: s => s.structureType === STRUCTURE_CONTAINER
      });
      const existingSite = source.pos.findInRange(FIND_CONSTRUCTION_SITES, 1, {
        filter: s => s.structureType === STRUCTURE_CONTAINER
      });

      if (existingContainer.length > 0 || existingSite.length > 0) {
        continue;
      }

      const pos = this.findAdjacentTileToward(source.pos, spawn.pos);
      if (pos && this.room.createConstructionSite(pos.x, pos.y, STRUCTURE_CONTAINER) === OK) {
        sites += 1;
      }
    }

    return sites;
  }

  private planControllerContainer(
    spawn: StructureSpawn,
    controller: StructureController,
    activeSites: number
  ): number {
    if (activeSites >= MAX_CONCURRENT_SITES) {
      return activeSites;
    }

    const existing = controller.pos.findInRange(FIND_STRUCTURES, 3, {
      filter: s => s.structureType === STRUCTURE_CONTAINER
    });
    const existingSite = controller.pos.findInRange(FIND_CONSTRUCTION_SITES, 3, {
      filter: s => s.structureType === STRUCTURE_CONTAINER
    });
    if (existing.length > 0 || existingSite.length > 0) {
      return activeSites;
    }

    const path = spawn.pos.findPathTo(controller.pos, { ignoreCreeps: true, range: 2 });
    if (path.length > 0) {
      const targetStep = path[path.length - 1];
      if (this.isBuildableTile(targetStep.x, targetStep.y, false)) {
        if (this.room.createConstructionSite(targetStep.x, targetStep.y, STRUCTURE_CONTAINER) === OK) {
          return activeSites + 1;
        }
      }
    }

    return activeSites;
  }

  private planCheckerboardStructures(
    spawn: StructureSpawn,
    structureType: BuildableStructureConstant,
    maxAllowed: number,
    activeSites: number
  ): number {
    let sites = activeSites;
    const existingCount =
      this.room.find(FIND_MY_STRUCTURES, { filter: s => s.structureType === structureType }).length +
      this.room.find(FIND_CONSTRUCTION_SITES, { filter: s => s.structureType === structureType }).length;

    let remaining = maxAllowed - existingCount;
    if (remaining <= 0) {
      return sites;
    }

    const terrain = this.room.getTerrain();
    const sources = this.room.find(FIND_SOURCES);
    const controller = this.room.controller;

    // Treat planned wall/rampart perimeter tiles as impassable barriers so all new buildings stay strictly INSIDE the walls
    const plannedWallKeys = new Set<number>(
      (this.room.memory.wallPlan?.tiles ?? []).map(t => t.y * 50 + t.x)
    );

    // BFS flood-fill from spawn along walkable tiles so structures stay clustered by actual walking distance
    const maxWalkDist = 14;
    const visited = new Set<number>();
    const queue: { x: number; y: number; dist: number }[] = [{ dist: 0, x: spawn.pos.x, y: spawn.pos.y }];
    visited.add(spawn.pos.y * 50 + spawn.pos.x);

    const openCandidates: { x: number; y: number }[] = [];
    const fallbackCandidates: { x: number; y: number }[] = [];

    let head = 0;
    while (head < queue.length) {
      const curr = queue[head++];

      if (curr.dist >= 2 && ((curr.x - spawn.pos.x) + (curr.y - spawn.pos.y)) % 2 === 0) {
        const validTile =
          curr.x >= 3 &&
          curr.x <= 46 &&
          curr.y >= 3 &&
          curr.y <= 46 &&
          !plannedWallKeys.has(curr.y * 50 + curr.x) &&
          this.isBuildableTile(curr.x, curr.y, true) &&
          !sources.some(s => s.pos.inRangeTo(curr.x, curr.y, 2)) &&
          !(controller && controller.pos.inRangeTo(curr.x, curr.y, 2));

        if (validTile) {
          const openNeighbors = this.countWalkableNeighbors(curr.x, curr.y, terrain);
          if (openNeighbors >= 5) {
            openCandidates.push({ x: curr.x, y: curr.y });
          } else if (openNeighbors >= 4) {
            fallbackCandidates.push({ x: curr.x, y: curr.y });
          }
        }
      }

      if (curr.dist >= maxWalkDist) {
        continue;
      }

      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          if (dx === 0 && dy === 0) {
            continue;
          }
          const nx = curr.x + dx;
          const ny = curr.y + dy;
          if (nx <= 1 || nx >= 48 || ny <= 1 || ny >= 48) {
            continue;
          }
          const key = ny * 50 + nx;
          if (visited.has(key) || plannedWallKeys.has(key)) {
            continue;
          }
          if (terrain.get(nx, ny) === TERRAIN_MASK_WALL) {
            continue;
          }
          visited.add(key);
          queue.push({ dist: curr.dist + 1, x: nx, y: ny });
        }
      }
    }

    const candidates = openCandidates.concat(fallbackCandidates);
    for (const pos of candidates) {
      if (remaining <= 0 || sites >= MAX_CONCURRENT_SITES) {
        break;
      }
      if (this.room.createConstructionSite(pos.x, pos.y, structureType) === OK) {
        remaining -= 1;
        sites += 1;
      }
    }

    return sites;
  }

  private countWalkableNeighbors(x: number, y: number, terrain: RoomTerrain): number {
    let count = 0;
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        if (dx === 0 && dy === 0) {
          continue;
        }
        if (terrain.get(x + dx, y + dy) !== TERRAIN_MASK_WALL) {
          count += 1;
        }
      }
    }
    return count;
  }

  private planLinks(
    spawn: StructureSpawn,
    controller: StructureController,
    rcl: number,
    activeSites: number
  ): number {
    let sites = activeSites;
    const maxLinks = CONTROLLER_STRUCTURES[STRUCTURE_LINK][rcl];
    const existingLinks = this.room.find(FIND_MY_STRUCTURES, { filter: s => s.structureType === STRUCTURE_LINK });
    const existingSites = this.room.find(FIND_CONSTRUCTION_SITES, {
      filter: s => s.structureType === STRUCTURE_LINK
    });
    let remaining = maxLinks - (existingLinks.length + existingSites.length);
    if (remaining <= 0) {
      return sites;
    }

    const hasLinkNear = (pos: RoomPosition, range: number): boolean =>
      existingLinks.some(l => l.pos.inRangeTo(pos, range)) || existingSites.some(s => s.pos.inRangeTo(pos, range));

    // 1. Controller Link (within range 2 of controller, near spawn direction)
    if (remaining > 0 && sites < MAX_CONCURRENT_SITES && !hasLinkNear(controller.pos, 3)) {
      const pos = this.findNearbyBuildableTile(controller.pos, 2, spawn.pos);
      if (pos && this.room.createConstructionSite(pos.x, pos.y, STRUCTURE_LINK) === OK) {
        remaining -= 1;
        sites += 1;
      }
    }

    // 2. Storage Link (prefer range 1 adjacent to storage for zero-walk hauler transfers, fallback to range 2)
    if (remaining > 0 && sites < MAX_CONCURRENT_SITES && this.room.storage && !hasLinkNear(this.room.storage.pos, 2)) {
      const pos =
        this.findNearbyBuildableTile(this.room.storage.pos, 1, spawn.pos) ??
        this.findNearbyBuildableTile(this.room.storage.pos, 2, spawn.pos);
      if (pos && this.room.createConstructionSite(pos.x, pos.y, STRUCTURE_LINK) === OK) {
        remaining -= 1;
        sites += 1;
      }
    }

    // 3. Source Links (RCL 6+, adjacent to each source container so static miners can deposit directly)
    const sources = this.room.find(FIND_SOURCES);
    for (const source of sources) {
      if (remaining <= 0 || sites >= MAX_CONCURRENT_SITES) {
        break;
      }
      if (hasLinkNear(source.pos, 2)) {
        continue;
      }
      const containers = source.pos.findInRange<StructureContainer>(FIND_STRUCTURES, 1, {
        filter: (s): s is StructureContainer => s.structureType === STRUCTURE_CONTAINER
      });
      const anchor = containers.length > 0 ? containers[0].pos : source.pos;
      const pos = this.findNearbyBuildableTile(anchor, 1, spawn.pos);
      if (pos && this.room.createConstructionSite(pos.x, pos.y, STRUCTURE_LINK) === OK) {
        remaining -= 1;
        sites += 1;
      }
    }

    return sites;
  }

  private findNearbyBuildableTile(anchor: RoomPosition, radius: number, toward: RoomPosition): RoomPosition | null {
    let bestPos: RoomPosition | null = null;
    let bestDist = Number.MAX_SAFE_INTEGER;

    for (let dx = -radius; dx <= radius; dx++) {
      for (let dy = -radius; dy <= radius; dy++) {
        if (dx === 0 && dy === 0) {
          continue;
        }
        const x = anchor.x + dx;
        const y = anchor.y + dy;
        if (x <= 2 || x >= 47 || y <= 2 || y >= 47) {
          continue;
        }
        if (!this.isBuildableTile(x, y, true)) {
          continue;
        }
        const dist = toward.getRangeTo(x, y);
        if (dist < bestDist) {
          bestDist = dist;
          bestPos = new RoomPosition(x, y, this.room.name);
        }
      }
    }

    return bestPos;
  }

  private planCoreRoads(spawn: StructureSpawn, controller: StructureController, activeSites: number): number {
    let sites = activeSites;
    const targets: RoomPosition[] = this.room.find(FIND_SOURCES).map(s => s.pos);
    targets.push(controller.pos);

    for (const target of targets) {
      if (sites >= MAX_CONCURRENT_SITES) {
        break;
      }

      const path = spawn.pos.findPathTo(target, { ignoreCreeps: true, range: 1 });
      for (const step of path) {
        if (sites >= MAX_CONCURRENT_SITES) {
          break;
        }
        if (step.x === spawn.pos.x && step.y === spawn.pos.y) {
          continue;
        }
        if (step.x <= 1 || step.x >= 48 || step.y <= 1 || step.y >= 48) {
          continue;
        }

        const existing = this.room.lookForAt(LOOK_STRUCTURES, step.x, step.y);
        const existingSite = this.room.lookForAt(LOOK_CONSTRUCTION_SITES, step.x, step.y);
        if (existing.length > 0 || existingSite.length > 0) {
          continue;
        }

        if (this.room.createConstructionSite(step.x, step.y, STRUCTURE_ROAD) === OK) {
          sites += 1;
        }
      }
    }

    return sites;
  }

  private findAdjacentTileToward(origin: RoomPosition, toward: RoomPosition): RoomPosition | null {
    const path = toward.findPathTo(origin, { ignoreCreeps: true, range: 1 });
    if (path.length > 0) {
      const last = path[path.length - 1];
      if (this.isBuildableTile(last.x, last.y, false)) {
        return new RoomPosition(last.x, last.y, this.room.name);
      }
    }

    const terrain = this.room.getTerrain();
    let bestPos: RoomPosition | null = null;
    let bestRange = Number.MAX_SAFE_INTEGER;

    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        if (dx === 0 && dy === 0) {
          continue;
        }
        const x = origin.x + dx;
        const y = origin.y + dy;
        if (x <= 1 || x >= 48 || y <= 1 || y >= 48) {
          continue;
        }
        if (terrain.get(x, y) === TERRAIN_MASK_WALL) {
          continue;
        }
        if (!this.isBuildableTile(x, y, false)) {
          continue;
        }
        const dist = toward.getRangeTo(x, y);
        if (dist < bestRange) {
          bestRange = dist;
          bestPos = new RoomPosition(x, y, this.room.name);
        }
      }
    }

    return bestPos;
  }

  private isBuildableTile(x: number, y: number, disallowRoad: boolean): boolean {
    const terrain = this.room.getTerrain();
    if (terrain.get(x, y) === TERRAIN_MASK_WALL) {
      return false;
    }

    const structures = this.room.lookForAt(LOOK_STRUCTURES, x, y);
    for (const s of structures) {
      if (disallowRoad || s.structureType !== STRUCTURE_ROAD) {
        return false;
      }
    }

    const sites = this.room.lookForAt(LOOK_CONSTRUCTION_SITES, x, y);
    if (sites.length > 0) {
      return false;
    }

    return true;
  }
}
