import { LabClusterAnchor } from "managers/LabManager";

export interface BuildPreviewItem {
  x: number;
  y: number;
  type: BuildableStructureConstant;
}

export interface RoomBuildPreview {
  targetRcl: number;
  items: BuildPreviewItem[];
}

const PLAN_INTERVAL = 50;
const MAX_CONCURRENT_SITES = 5;

/**
 * Compact 4x4 10-lab stamp where the first 2 tiles (1,1) and (2,2) are the input labs
 * (within range 2 of all 8 output labs) and the diagonal corridor tiles (2,1), (1,2), (3,0), (0,3)
 * remain open for creep walking access.
 */
const LAB_STAMP_OFFSETS: [number, number][] = [
  [1, 1], // Input Lab 1 (RCL 6)
  [2, 2], // Input Lab 2 (RCL 6)
  [2, 0], // Output Lab 1 (RCL 6)
  [1, 0], // Output Lab 2 (RCL 7)
  [3, 1], // Output Lab 3 (RCL 7)
  [0, 2], // Output Lab 4 (RCL 7)
  [0, 1], // Output Lab 5 (RCL 8)
  [3, 2], // Output Lab 6 (RCL 8)
  [1, 3], // Output Lab 7 (RCL 8)
  [2, 3] // Output Lab 8 (RCL 8)
];

const LAB_CORRIDOR_OFFSETS: [number, number][] = [
  [2, 1],
  [1, 2],
  [3, 0],
  [0, 3]
];

export class RoomPlanner {
  private room: Room;

  public constructor(room: Room) {
    this.room = room;
  }

  public run(): void {
    const controller = this.room.controller;
    if (!controller || !controller.my) {
      return;
    }

    const lastPlanned = this.room.memory.lastPlannedTick;
    const spawns = this.room.find(FIND_MY_SPAWNS);
    if (spawns.length === 0) {
      if (lastPlanned === undefined || Game.time - lastPlanned >= PLAN_INTERVAL) {
        this.room.memory.lastPlannedTick = Game.time;
        this.planInitialSpawn(controller);
      }
      return;
    }
    const spawn = spawns[0];
    const rcl = controller.level;

    const needsPreview = !this.room.memory.buildPreview;
    if (!needsPreview && lastPlanned !== undefined && Game.time - lastPlanned < PLAN_INTERVAL) {
      return;
    }
    this.room.memory.lastPlannedTick = Game.time;

    let activeSites = this.room.find(FIND_CONSTRUCTION_SITES).length;
    if (activeSites < MAX_CONCURRENT_SITES) {
      // 1. Source containers (RCL 1+)
      activeSites = this.planSourceContainers(spawn, activeSites);
    }

    // 2. Links (RCL 5+): Controller Link -> Storage Link -> Source Links (build early to free up haulers)
    if (rcl >= 5 && activeSites < MAX_CONCURRENT_SITES) {
      activeSites = this.planLinks(spawn, controller, rcl, activeSites);
    }

    // 3. Extensions (RCL 2+)
    if (rcl >= 2 && activeSites < MAX_CONCURRENT_SITES) {
      activeSites = this.planCheckerboardStructures(
        spawn,
        STRUCTURE_EXTENSION,
        CONTROLLER_STRUCTURES[STRUCTURE_EXTENSION][rcl],
        activeSites
      );
    }

    // 4. Towers (RCL 3+)
    if (rcl >= 3 && activeSites < MAX_CONCURRENT_SITES) {
      activeSites = this.planCheckerboardStructures(
        spawn,
        STRUCTURE_TOWER,
        CONTROLLER_STRUCTURES[STRUCTURE_TOWER][rcl],
        activeSites
      );
    }

    // 5. Controller container (RCL 2+)
    if (rcl >= 2 && activeSites < MAX_CONCURRENT_SITES) {
      activeSites = this.planControllerContainer(spawn, controller, activeSites);
    }

    // 6. Storage (RCL 4+)
    if (rcl >= 4 && activeSites < MAX_CONCURRENT_SITES) {
      activeSites = this.planCheckerboardStructures(
        spawn,
        STRUCTURE_STORAGE,
        CONTROLLER_STRUCTURES[STRUCTURE_STORAGE][rcl],
        activeSites
      );
    }

    // 7. Terminal, Extractor & Labs (RCL 6+); reserve lab cluster early at RCL 5+ so extensions/roads don't take it
    if (rcl >= 5) {
      this.ensureLabCluster(spawn);
    }
    if (rcl >= 6 && activeSites < MAX_CONCURRENT_SITES) {
      activeSites = this.planTerminal(spawn, activeSites);
    }
    if (rcl >= 6 && activeSites < MAX_CONCURRENT_SITES) {
      activeSites = this.planExtractor(activeSites);
    }
    if (rcl >= 6 && activeSites < MAX_CONCURRENT_SITES) {
      activeSites = this.planLabs(spawn, rcl, activeSites);
    }

    // 8. Roads from spawn to sources, controller, and (RCL 6+) mineral (RCL 2+)
    if (rcl >= 2 && activeSites < MAX_CONCURRENT_SITES) {
      activeSites = this.planCoreRoads(spawn, controller, rcl, activeSites);
    }

    // 9. Checkerboard lattice roads around built base structures once all buildings & core roads are done (RCL 3+)
    if (rcl >= 3 && activeSites === 0) {
      this.planBaseRoads(spawn, activeSites);
    }

    // 10. Refresh cached next-RCL building preview in RoomMemory
    this.updateBuildPreview(spawn, controller, rcl);
  }

  public drawPreview(): void {
    if (this.room.memory.showBuildPreview === false) {
      return;
    }
    const preview = this.room.memory.buildPreview;
    if (!preview || preview.items.length === 0) {
      return;
    }

    const visual = this.room.visual;
    for (const item of preview.items) {
      let color = "#ffdd44";
      let label = "E";
      if (item.type === STRUCTURE_LINK) {
        color = "#cc66ff";
        label = "L";
      } else if (item.type === STRUCTURE_TOWER) {
        color = "#ff5544";
        label = "T";
      } else if (item.type === STRUCTURE_STORAGE) {
        color = "#44ddff";
        label = "S";
      } else if (item.type === STRUCTURE_TERMINAL) {
        color = "#ffaa44";
        label = "M";
      } else if (item.type === STRUCTURE_EXTRACTOR) {
        color = "#44ffaa";
        label = "X";
      } else if (item.type === STRUCTURE_LAB) {
        color = "#00e5ff";
        label = "Lb";
      }

      visual.circle(item.x, item.y, {
        fill: "transparent",
        opacity: 0.55,
        radius: 0.38,
        stroke: color,
        strokeWidth: 0.08
      });
      visual.text(label, item.x, item.y + 0.16, {
        align: "center",
        color,
        font: "bold 0.45 sans-serif",
        opacity: 0.75
      });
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

    const candidates = this.getCheckerboardCandidates(spawn, this.getLabClusterKeys());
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

  private getCheckerboardCandidates(spawn: StructureSpawn, reservedKeys?: Set<number>): { x: number; y: number }[] {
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

    const openCandidates: { x: number; y: number; manhattan: number; dist: number }[] = [];
    const fallbackCandidates: { x: number; y: number; manhattan: number; dist: number }[] = [];

    let head = 0;
    while (head < queue.length) {
      const curr = queue[head++];
      const currKey = curr.y * 50 + curr.x;

      if (curr.dist >= 2 && ((curr.x - spawn.pos.x) + (curr.y - spawn.pos.y)) % 2 === 0) {
        const validTile =
          curr.x >= 3 &&
          curr.x <= 46 &&
          curr.y >= 3 &&
          curr.y <= 46 &&
          !plannedWallKeys.has(currKey) &&
          !(reservedKeys && reservedKeys.has(currKey)) &&
          this.isBuildableTile(curr.x, curr.y, true) &&
          !sources.some(s => s.pos.inRangeTo(curr.x, curr.y, 2)) &&
          !(controller && controller.pos.inRangeTo(curr.x, curr.y, 2));

        if (validTile) {
          const manhattan = Math.abs(curr.x - spawn.pos.x) + Math.abs(curr.y - spawn.pos.y);
          const openNeighbors = this.countWalkableNeighbors(curr.x, curr.y, terrain);
          if (openNeighbors >= 5) {
            openCandidates.push({ dist: curr.dist, manhattan, x: curr.x, y: curr.y });
          } else if (openNeighbors >= 4) {
            fallbackCandidates.push({ dist: curr.dist, manhattan, x: curr.x, y: curr.y });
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

    const byRhombus = (
      a: { manhattan: number; dist: number },
      b: { manhattan: number; dist: number }
    ): number => a.manhattan - b.manhattan || a.dist - b.dist;
    openCandidates.sort(byRhombus);
    fallbackCandidates.sort(byRhombus);

    return openCandidates.concat(fallbackCandidates);
  }

  private updateBuildPreview(spawn: StructureSpawn, controller: StructureController, rcl: number): void {
    const targetRcl = Math.min(8, rcl + 1);
    const items: BuildPreviewItem[] = [];
    const reserved = new Set<number>();

    const countOf = (type: BuildableStructureConstant): number =>
      this.room.find(FIND_MY_STRUCTURES, { filter: s => s.structureType === type }).length +
      this.room.find(FIND_CONSTRUCTION_SITES, { filter: s => s.structureType === type }).length;

    // 1. Links unlocked at targetRcl (Controller Link -> Storage Link -> Source Links)
    if (targetRcl >= 5) {
      const existingLinks = this.room.find(FIND_MY_STRUCTURES, { filter: s => s.structureType === STRUCTURE_LINK });
      const existingLinkSites = this.room.find(FIND_CONSTRUCTION_SITES, {
        filter: s => s.structureType === STRUCTURE_LINK
      });
      let linksRemaining = CONTROLLER_STRUCTURES[STRUCTURE_LINK][targetRcl] - (existingLinks.length + existingLinkSites.length);
      const hasLinkNear = (pos: RoomPosition, range: number): boolean =>
        existingLinks.some(l => l.pos.inRangeTo(pos, range)) ||
        existingLinkSites.some(s => s.pos.inRangeTo(pos, range));

      if (linksRemaining > 0 && !hasLinkNear(controller.pos, 3)) {
        const pos = this.findNearbyBuildableTile(controller.pos, 2, spawn.pos, reserved);
        if (pos) {
          items.push({ type: STRUCTURE_LINK, x: pos.x, y: pos.y });
          reserved.add(pos.y * 50 + pos.x);
          linksRemaining -= 1;
        }
      }
      if (linksRemaining > 0 && this.room.storage && !hasLinkNear(this.room.storage.pos, 2)) {
        const pos =
          this.findNearbyBuildableTile(this.room.storage.pos, 1, spawn.pos, reserved) ??
          this.findNearbyBuildableTile(this.room.storage.pos, 2, spawn.pos, reserved);
        if (pos) {
          items.push({ type: STRUCTURE_LINK, x: pos.x, y: pos.y });
          reserved.add(pos.y * 50 + pos.x);
          linksRemaining -= 1;
        }
      }
      if (linksRemaining > 0) {
        const refPos = this.room.storage ? this.room.storage.pos : spawn.pos;
        const sources = this.room.find(FIND_SOURCES).sort((a, b) => refPos.getRangeTo(b.pos) - refPos.getRangeTo(a.pos));
        for (const source of sources) {
          if (linksRemaining <= 0) {
            break;
          }
          if (hasLinkNear(source.pos, 2)) {
            continue;
          }
          const containers = source.pos.findInRange<StructureContainer>(FIND_STRUCTURES, 1, {
            filter: (s): s is StructureContainer => s.structureType === STRUCTURE_CONTAINER
          });
          const anchor = containers.length > 0 ? containers[0].pos : source.pos;
          const pos = this.findNearbyBuildableTile(anchor, 1, spawn.pos, reserved);
          if (pos) {
            items.push({ type: STRUCTURE_LINK, x: pos.x, y: pos.y });
            reserved.add(pos.y * 50 + pos.x);
            linksRemaining -= 1;
          }
        }
      }
    }

    // 2. Reserve lab cluster tiles if RCL 5+ (targetRcl >= 6) so extensions don't claim them
    const labCluster = targetRcl >= 6 ? this.ensureLabCluster(spawn) : this.room.memory.labCluster;
    if (labCluster) {
      for (const [dx, dy] of LAB_STAMP_OFFSETS) {
        reserved.add((labCluster.y + dy) * 50 + (labCluster.x + dx));
      }
    }

    // 3. Checkerboard structures in exact build order: Extensions -> Towers -> Storage
    const candidates = this.getCheckerboardCandidates(spawn, reserved);
    let candIdx = 0;
    const takeCheckerboard = (type: BuildableStructureConstant, maxAllowed: number): void => {
      let rem = maxAllowed - countOf(type);
      while (rem > 0 && candIdx < candidates.length) {
        const pos = candidates[candIdx++];
        items.push({ type, x: pos.x, y: pos.y });
        reserved.add(pos.y * 50 + pos.x);
        rem -= 1;
      }
    };

    if (targetRcl >= 2) {
      takeCheckerboard(STRUCTURE_EXTENSION, CONTROLLER_STRUCTURES[STRUCTURE_EXTENSION][targetRcl]);
    }
    if (targetRcl >= 3) {
      takeCheckerboard(STRUCTURE_TOWER, CONTROLLER_STRUCTURES[STRUCTURE_TOWER][targetRcl]);
    }
    if (targetRcl >= 4) {
      takeCheckerboard(STRUCTURE_STORAGE, CONTROLLER_STRUCTURES[STRUCTURE_STORAGE][targetRcl]);
    }
    if (targetRcl >= 6) {
      if (countOf(STRUCTURE_TERMINAL) === 0) {
        const termPos =
          (this.room.storage
            ? this.findNearbyBuildableTile(this.room.storage.pos, 2, spawn.pos, reserved)
            : null) ?? (candIdx < candidates.length ? candidates[candIdx++] : null);
        if (termPos) {
          items.push({ type: STRUCTURE_TERMINAL, x: termPos.x, y: termPos.y });
          reserved.add(termPos.y * 50 + termPos.x);
        }
      }
      if (countOf(STRUCTURE_EXTRACTOR) === 0) {
        const minerals = this.room.find(FIND_MINERALS);
        if (minerals.length > 0) {
          items.push({ type: STRUCTURE_EXTRACTOR, x: minerals[0].pos.x, y: minerals[0].pos.y });
        }
      }
      if (labCluster) {
        const maxLabs = CONTROLLER_STRUCTURES[STRUCTURE_LAB][targetRcl];
        let labsRemaining = maxLabs - countOf(STRUCTURE_LAB);
        for (const [dx, dy] of LAB_STAMP_OFFSETS) {
          if (labsRemaining <= 0) {
            break;
          }
          const lx = labCluster.x + dx;
          const ly = labCluster.y + dy;
          const hasLab =
            this.room.lookForAt(LOOK_STRUCTURES, lx, ly).some(s => s.structureType === STRUCTURE_LAB) ||
            this.room.lookForAt(LOOK_CONSTRUCTION_SITES, lx, ly).some(s => s.structureType === STRUCTURE_LAB);
          if (!hasLab) {
            items.push({ type: STRUCTURE_LAB, x: lx, y: ly });
            labsRemaining -= 1;
          }
        }
      }
    }

    this.room.memory.buildPreview = { items, targetRcl };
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

    // 3. Source Links (RCL 6+): sort farthest from Storage first so the longest haul route is eliminated first
    const refPos = this.room.storage ? this.room.storage.pos : spawn.pos;
    const sources = this.room.find(FIND_SOURCES).sort((a, b) => refPos.getRangeTo(b.pos) - refPos.getRangeTo(a.pos));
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

  private planTerminal(spawn: StructureSpawn, activeSites: number): number {
    if (activeSites >= MAX_CONCURRENT_SITES || this.room.terminal) {
      return activeSites;
    }
    const existingSite = this.room.find(FIND_CONSTRUCTION_SITES, {
      filter: s => s.structureType === STRUCTURE_TERMINAL
    });
    if (existingSite.length > 0) {
      return activeSites;
    }

    const pos =
      (this.room.storage ? this.findNearbyBuildableTile(this.room.storage.pos, 2, spawn.pos) : null) ??
      this.getCheckerboardCandidates(spawn)[0];
    if (pos && this.room.createConstructionSite(pos.x, pos.y, STRUCTURE_TERMINAL) === OK) {
      return activeSites + 1;
    }
    return activeSites;
  }

  private planExtractor(activeSites: number): number {
    if (activeSites >= MAX_CONCURRENT_SITES) {
      return activeSites;
    }
    const existing =
      this.room.find(FIND_MY_STRUCTURES, { filter: s => s.structureType === STRUCTURE_EXTRACTOR }).length +
      this.room.find(FIND_CONSTRUCTION_SITES, { filter: s => s.structureType === STRUCTURE_EXTRACTOR }).length;
    if (existing > 0) {
      return activeSites;
    }

    const minerals = this.room.find(FIND_MINERALS);
    if (minerals.length > 0) {
      const mPos = minerals[0].pos;
      if (this.room.createConstructionSite(mPos.x, mPos.y, STRUCTURE_EXTRACTOR) === OK) {
        return activeSites + 1;
      }
    }
    return activeSites;
  }

  private getLabClusterKeys(): Set<number> {
    const keys = new Set<number>();
    const cluster = this.room.memory.labCluster;
    if (cluster) {
      for (const [dx, dy] of LAB_STAMP_OFFSETS) {
        keys.add((cluster.y + dy) * 50 + (cluster.x + dx));
      }
    }
    return keys;
  }

  /**
   * Finds and persists a compact 4x4 10-lab footprint inside the room's planned walls near Storage/Spawn.
   */
  private ensureLabCluster(spawn: StructureSpawn): LabClusterAnchor | undefined {
    const existing = this.room.memory.labCluster;
    if (existing) {
      return existing;
    }

    const terrain = this.room.getTerrain();
    const sources = this.room.find(FIND_SOURCES);
    const controller = this.room.controller;
    const minerals = this.room.find(FIND_MINERALS);
    const plannedWallKeys = new Set<number>(
      (this.room.memory.wallPlan?.tiles ?? []).map(t => t.y * 50 + t.x)
    );

    const anchorPos = this.room.storage ? this.room.storage.pos : spawn.pos;

    // Collect all tiles reachable from anchorPos without crossing planned walls (strictly inside base)
    const insideKeys = new Set<number>();
    const visited = new Set<number>();
    const queue: { x: number; y: number; dist: number }[] = [{ dist: 0, x: anchorPos.x, y: anchorPos.y }];
    visited.add(anchorPos.y * 50 + anchorPos.x);
    let head = 0;
    while (head < queue.length) {
      const curr = queue[head++];
      insideKeys.add(curr.y * 50 + curr.x);
      if (curr.dist >= 16) {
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
          const nk = ny * 50 + nx;
          if (visited.has(nk) || plannedWallKeys.has(nk) || terrain.get(nx, ny) === TERRAIN_MASK_WALL) {
            continue;
          }
          visited.add(nk);
          queue.push({ dist: curr.dist + 1, x: nx, y: ny });
        }
      }
    }

    const isValidAnchor = (ox: number, oy: number, disallowRoad: boolean): boolean => {
      if (ox < 3 || ox > 43 || oy < 3 || oy > 43) {
        return false;
      }
      for (const [dx, dy] of LAB_STAMP_OFFSETS) {
        const x = ox + dx;
        const y = oy + dy;
        const key = y * 50 + x;
        if (!insideKeys.has(key) || plannedWallKeys.has(key)) {
          return false;
        }
        if (!this.isBuildableTile(x, y, disallowRoad)) {
          return false;
        }
        if (
          sources.some(s => s.pos.inRangeTo(x, y, 1)) ||
          minerals.some(m => m.pos.inRangeTo(x, y, 1)) ||
          (controller && controller.pos.inRangeTo(x, y, 2))
        ) {
          return false;
        }
      }
      for (const [dx, dy] of LAB_CORRIDOR_OFFSETS) {
        const x = ox + dx;
        const y = oy + dy;
        if (terrain.get(x, y) === TERRAIN_MASK_WALL || plannedWallKeys.has(y * 50 + x)) {
          return false;
        }
        const structs = this.room.lookForAt(LOOK_STRUCTURES, x, y);
        if (structs.some(s => s.structureType !== STRUCTURE_ROAD && s.structureType !== STRUCTURE_RAMPART)) {
          return false;
        }
      }
      return true;
    };

    const search = (disallowRoad: boolean): LabClusterAnchor | undefined => {
      let best: LabClusterAnchor | undefined;
      let bestScore = Number.MAX_SAFE_INTEGER;
      for (let oy = 3; oy <= 43; oy++) {
        for (let ox = 3; ox <= 43; ox++) {
          if (!isValidAnchor(ox, oy, disallowRoad)) {
            continue;
          }
          const cx = ox + 1.5;
          const cy = oy + 1.5;
          const distAnchor = Math.abs(cx - anchorPos.x) + Math.abs(cy - anchorPos.y);
          const distSpawn = Math.abs(cx - spawn.pos.x) + Math.abs(cy - spawn.pos.y);
          const score = distAnchor * 2 + distSpawn;
          if (score < bestScore) {
            bestScore = score;
            best = { x: ox, y: oy };
          }
        }
      }
      return best;
    };

    const chosen = search(true) ?? search(false);
    if (chosen) {
      this.room.memory.labCluster = chosen;
    }
    return chosen;
  }

  private planLabs(spawn: StructureSpawn, rcl: number, activeSites: number): number {
    let sites = activeSites;
    if (sites >= MAX_CONCURRENT_SITES) {
      return sites;
    }

    const maxLabs = CONTROLLER_STRUCTURES[STRUCTURE_LAB][rcl];
    const existingCount =
      this.room.find(FIND_MY_STRUCTURES, { filter: s => s.structureType === STRUCTURE_LAB }).length +
      this.room.find(FIND_CONSTRUCTION_SITES, { filter: s => s.structureType === STRUCTURE_LAB }).length;
    let remaining = maxLabs - existingCount;
    if (remaining <= 0) {
      return sites;
    }

    const cluster = this.ensureLabCluster(spawn);
    if (!cluster) {
      return sites;
    }

    for (const [dx, dy] of LAB_STAMP_OFFSETS) {
      if (remaining <= 0 || sites >= MAX_CONCURRENT_SITES) {
        break;
      }
      const x = cluster.x + dx;
      const y = cluster.y + dy;
      const hasLab =
        this.room.lookForAt(LOOK_STRUCTURES, x, y).some(s => s.structureType === STRUCTURE_LAB) ||
        this.room.lookForAt(LOOK_CONSTRUCTION_SITES, x, y).some(s => s.structureType === STRUCTURE_LAB);
      if (hasLab) {
        continue;
      }
      if (this.room.createConstructionSite(x, y, STRUCTURE_LAB) === OK) {
        remaining -= 1;
        sites += 1;
      }
    }

    return sites;
  }

  private findNearbyBuildableTile(
    anchor: RoomPosition,
    radius: number,
    toward: RoomPosition,
    reservedKeys?: Set<number>
  ): RoomPosition | null {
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
        if (reservedKeys && reservedKeys.has(y * 50 + x)) {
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

  private getReservedPlannedKeys(): Set<number> {
    const keys = this.getLabClusterKeys();
    const items = this.room.memory.buildPreview?.items;
    if (items) {
      for (const item of items) {
        keys.add(item.y * 50 + item.x);
      }
    }
    return keys;
  }

  private planCoreRoads(spawn: StructureSpawn, controller: StructureController, rcl: number, activeSites: number): number {
    let sites = activeSites;
    const reservedPlannedKeys = this.getReservedPlannedKeys();
    const solidWallKeys = new Set<number>(
      (this.room.memory.wallPlan?.tiles ?? []).filter(t => t.type === "wall").map(t => t.y * 50 + t.x)
    );
    const targets: RoomPosition[] = this.room.find(FIND_SOURCES).map(s => s.pos);
    targets.push(controller.pos);
    if (rcl >= 6) {
      for (const mineral of this.room.find(FIND_MINERALS)) {
        targets.push(mineral.pos);
      }
    }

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
        const key = step.y * 50 + step.x;
        if (reservedPlannedKeys.has(key) || solidWallKeys.has(key)) {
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

  /**
   * Builds the checkerboard road lattice on odd-parity cardinal neighbors around every built
   * Spawn, Extension, Tower, Storage, and Link without ever blocking even-parity or planned slots.
   */
  private planBaseRoads(spawn: StructureSpawn, activeSites: number): number {
    let sites = activeSites;
    const terrain = this.room.getTerrain();
    const reservedPlannedKeys = this.getReservedPlannedKeys();
    const plannedWallKeys = new Set<number>(
      (this.room.memory.wallPlan?.tiles ?? []).map(t => t.y * 50 + t.x)
    );
    const coreStructs = this.room.find(FIND_MY_STRUCTURES, {
      filter: s =>
        s.structureType === STRUCTURE_SPAWN ||
        s.structureType === STRUCTURE_EXTENSION ||
        s.structureType === STRUCTURE_TOWER ||
        s.structureType === STRUCTURE_STORAGE ||
        s.structureType === STRUCTURE_LINK
    });

    const cardinalDirs: [number, number][] = [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1]
    ];
    const checked = new Set<number>();

    for (const s of coreStructs) {
      if (sites >= MAX_CONCURRENT_SITES) {
        break;
      }
      for (const [dx, dy] of cardinalDirs) {
        if (sites >= MAX_CONCURRENT_SITES) {
          break;
        }
        const nx = s.pos.x + dx;
        const ny = s.pos.y + dy;
        if (nx <= 2 || nx >= 47 || ny <= 2 || ny >= 47) {
          continue;
        }
        const key = ny * 50 + nx;
        if (checked.has(key) || plannedWallKeys.has(key) || reservedPlannedKeys.has(key)) {
          continue;
        }
        checked.add(key);

        // Keep even-parity tiles free for checkerboard buildings; roads only go on odd-parity alleys
        if (Math.abs(nx - spawn.pos.x + (ny - spawn.pos.y)) % 2 !== 1) {
          continue;
        }
        if (terrain.get(nx, ny) === TERRAIN_MASK_WALL) {
          continue;
        }

        const existing = this.room.lookForAt(LOOK_STRUCTURES, nx, ny);
        const existingSite = this.room.lookForAt(LOOK_CONSTRUCTION_SITES, nx, ny);
        if (existing.length > 0 || existingSite.length > 0) {
          continue;
        }

        if (this.room.createConstructionSite(nx, ny, STRUCTURE_ROAD) === OK) {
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
