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

export interface RoomBasePlan {
  storage?: { x: number; y: number };
  storageLink?: { x: number; y: number };
  terminal?: { x: number; y: number };
  controllerLink?: { x: number; y: number };
  sourceLinks?: { x: number; y: number; sourceId: Id<Source> }[];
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

/**
 * Compact 3x3 5-extension "flower" pod around a shared center road (0,0):
 *   R E R
 *   E R E
 *   R E E
 * A hauler standing on (0,0) fills all 5 extensions without moving, with 3 open diagonal road entrances.
 */
const FLOWER_EXT_OFFSETS: [number, number][] = [
  [0, -1],
  [-1, 0],
  [1, 0],
  [0, 1],
  [1, 1]
];

const FLOWER_ROAD_OFFSETS: [number, number][] = [
  [0, 0],
  [-1, -1],
  [1, -1],
  [-1, 1]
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

    const needsPlan = !this.room.memory.buildPreview || !this.room.memory.basePlan;
    if (!needsPlan && lastPlanned !== undefined && Game.time - lastPlanned < PLAN_INTERVAL) {
      return;
    }
    this.room.memory.lastPlannedTick = Game.time;

    // 0. Upfront reservation at RCL 1+: reserve tight Storage/Link/Terminal hub, Controller/Source Links, and 10-Lab cluster
    this.ensureBasePlan(spawn, controller);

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
      activeSites = this.planStorage(spawn, activeSites);
    }

    // 7. Extractor, Terminal & Labs (RCL 6+): cheap 5k Extractor first so mineral mining starts before 100k Terminal/Labs
    if (rcl >= 6 && activeSites < MAX_CONCURRENT_SITES) {
      activeSites = this.planExtractor(activeSites);
    }
    if (rcl >= 6 && activeSites < MAX_CONCURRENT_SITES) {
      activeSites = this.planTerminal(spawn, activeSites);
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
    const basePlan = this.room.memory.basePlan;
    const labCluster = this.room.memory.labCluster;
    if ((!preview || preview.items.length === 0) && !basePlan && !labCluster) {
      return;
    }

    const visual = this.room.visual;
    const drawnKeys = new Set<number>();

    const drawMarker = (x: number, y: number, type: BuildableStructureConstant, alpha: number): void => {
      const key = y * 50 + x;
      if (drawnKeys.has(key)) {
        return;
      }
      drawnKeys.add(key);

      let color = "#ffdd44";
      let label = "E";
      if (type === STRUCTURE_LINK) {
        color = "#cc66ff";
        label = "L";
      } else if (type === STRUCTURE_TOWER) {
        color = "#ff5544";
        label = "T";
      } else if (type === STRUCTURE_STORAGE) {
        color = "#44ddff";
        label = "S";
      } else if (type === STRUCTURE_TERMINAL) {
        color = "#ffaa44";
        label = "M";
      } else if (type === STRUCTURE_EXTRACTOR) {
        color = "#44ffaa";
        label = "X";
      } else if (type === STRUCTURE_LAB) {
        color = "#00e5ff";
        label = "Lb";
      }

      visual.circle(x, y, {
        fill: "transparent",
        opacity: alpha * 0.75,
        radius: 0.38,
        stroke: color,
        strokeWidth: 0.08
      });
      visual.text(label, x, y + 0.16, {
        align: "center",
        color,
        font: "bold 0.45 sans-serif",
        opacity: alpha
      });
    };

    // 1. Next-RCL items at full preview brightness
    if (preview) {
      for (const item of preview.items) {
        drawMarker(item.x, item.y, item.type, 0.8);
      }
    }

    // 2. Long-term reserved blueprint (Storage, Terminal, Links, 10-Lab cluster) at softer opacity
    const hasStructAt = (x: number, y: number, type: BuildableStructureConstant): boolean =>
      this.room.lookForAt(LOOK_STRUCTURES, x, y).some(s => s.structureType === type);

    if (basePlan) {
      if (basePlan.storage && !hasStructAt(basePlan.storage.x, basePlan.storage.y, STRUCTURE_STORAGE)) {
        drawMarker(basePlan.storage.x, basePlan.storage.y, STRUCTURE_STORAGE, 0.48);
      }
      if (basePlan.terminal && !hasStructAt(basePlan.terminal.x, basePlan.terminal.y, STRUCTURE_TERMINAL)) {
        drawMarker(basePlan.terminal.x, basePlan.terminal.y, STRUCTURE_TERMINAL, 0.48);
      }
      if (basePlan.storageLink && !hasStructAt(basePlan.storageLink.x, basePlan.storageLink.y, STRUCTURE_LINK)) {
        drawMarker(basePlan.storageLink.x, basePlan.storageLink.y, STRUCTURE_LINK, 0.48);
      }
      if (basePlan.controllerLink && !hasStructAt(basePlan.controllerLink.x, basePlan.controllerLink.y, STRUCTURE_LINK)) {
        drawMarker(basePlan.controllerLink.x, basePlan.controllerLink.y, STRUCTURE_LINK, 0.48);
      }
      if (basePlan.sourceLinks) {
        for (const sl of basePlan.sourceLinks) {
          if (!hasStructAt(sl.x, sl.y, STRUCTURE_LINK)) {
            drawMarker(sl.x, sl.y, STRUCTURE_LINK, 0.48);
          }
        }
      }
    }

    if (labCluster) {
      for (const [dx, dy] of LAB_STAMP_OFFSETS) {
        const lx = labCluster.x + dx;
        const ly = labCluster.y + dy;
        if (!hasStructAt(lx, ly, STRUCTURE_LAB)) {
          drawMarker(lx, ly, STRUCTURE_LAB, 0.42);
        }
      }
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
    const terrain = this.room.getTerrain();

    // Compute actual BFS walking distance maps from each Source and the Controller so rock ridges never fool placement
    const computeWalkDist = (start: RoomPosition): Int16Array => {
      const dist = new Int16Array(2500).fill(-1);
      const startKey = start.y * 50 + start.x;
      dist[startKey] = 0;
      const q: number[] = [startKey];
      let head = 0;
      while (head < q.length) {
        const k = q[head++];
        const d = dist[k];
        const cx = k % 50;
        const cy = Math.floor(k / 50);
        for (let dx = -1; dx <= 1; dx++) {
          for (let dy = -1; dy <= 1; dy++) {
            if (dx === 0 && dy === 0) {
              continue;
            }
            const nx = cx + dx;
            const ny = cy + dy;
            if (nx < 1 || nx > 48 || ny < 1 || ny > 48) {
              continue;
            }
            const nk = ny * 50 + nx;
            if (dist[nk] === -1 && terrain.get(nx, ny) !== TERRAIN_MASK_WALL) {
              dist[nk] = d + 1;
              q.push(nk);
            }
          }
        }
      }
      return dist;
    };

    const srcDists = sources.map(s => computeWalkDist(s.pos));
    const ctrlDist = computeWalkDist(controller.pos);

    let bestX = -1;
    let bestY = -1;
    let bestScore = -Number.MAX_SAFE_INTEGER;

    for (let y = 7; y <= 42; y++) {
      for (let x = 7; x <= 42; x++) {
        const k = y * 50 + x;
        if (terrain.get(x, y) === TERRAIN_MASK_WALL || ctrlDist[k] < 0) {
          continue;
        }
        if (srcDists.some(d => d[k] < 0)) {
          continue;
        }
        if (sources.some(s => s.pos.inRangeTo(x, y, 3)) || controller.pos.inRangeTo(x, y, 3)) {
          continue;
        }
        if (this.countWalkableNeighbors(x, y, terrain) < 8) {
          continue;
        }
        if (!this.isBuildableTile(x, y, true)) {
          continue;
        }

        // Count open walkable tiles in a 9x9 area (radius 4) so base has plenty of room for extensions & hub
        let open4 = 0;
        for (let dy = -4; dy <= 4; dy++) {
          for (let dx = -4; dx <= 4; dx++) {
            if (terrain.get(x + dx, y + dy) !== TERRAIN_MASK_WALL) {
              open4 += 1;
            }
          }
        }
        if (open4 < 60) {
          continue;
        }

        const totalSrcWalk = srcDists.reduce((sum, d) => sum + d[k], 0);
        const score = open4 * 2 - totalSrcWalk * 5 - ctrlDist[k] * 3;
        if (score > bestScore) {
          bestScore = score;
          bestX = x;
          bestY = y;
        }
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

    const reservedKeys = this.getReservedBaseKeys();
    const path = spawn.pos.findPathTo(controller.pos, { ignoreCreeps: true, range: 2 });
    if (path.length > 0) {
      const targetStep = path[path.length - 1];
      if (
        !reservedKeys.has(targetStep.y * 50 + targetStep.x) &&
        this.isBuildableTile(targetStep.x, targetStep.y, false)
      ) {
        if (this.room.createConstructionSite(targetStep.x, targetStep.y, STRUCTURE_CONTAINER) === OK) {
          return activeSites + 1;
        }
      }
      const fallbackPos = this.findNearbyBuildableTile(controller.pos, 2, spawn.pos, reservedKeys);
      if (fallbackPos && this.room.createConstructionSite(fallbackPos.x, fallbackPos.y, STRUCTURE_CONTAINER) === OK) {
        return activeSites + 1;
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

    const reserved = this.getReservedBaseKeys();
    const candidates =
      structureType === STRUCTURE_EXTENSION
        ? this.getExtensionFlowerCandidates(spawn, reserved)
        : this.getCheckerboardCandidates(spawn, reserved);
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

  private planStorage(spawn: StructureSpawn, activeSites: number): number {
    if (activeSites >= MAX_CONCURRENT_SITES || this.room.storage) {
      return activeSites;
    }
    const existingSite = this.room.find(FIND_CONSTRUCTION_SITES, {
      filter: s => s.structureType === STRUCTURE_STORAGE
    });
    if (existingSite.length > 0) {
      return activeSites;
    }

    const planned = this.room.memory.basePlan?.storage;
    if (planned && this.isBuildableTile(planned.x, planned.y, false)) {
      if (this.room.createConstructionSite(planned.x, planned.y, STRUCTURE_STORAGE) === OK) {
        return activeSites + 1;
      }
    }

    return this.planCheckerboardStructures(spawn, STRUCTURE_STORAGE, 1, activeSites);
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

  /**
   * Stamps compact 3x3 5-extension flower pods inside the room's planned walls by BFS walking distance
   * from Spawn, leaving 3 diagonal road entrances + center road per pod. Falls back to checkerboard
   * tiles if rocky terrain prevents fitting all 60 extensions as pods.
   */
  private getExtensionFlowerCandidates(spawn: StructureSpawn, reservedKeys?: Set<number>): { x: number; y: number }[] {
    const insideWalkDist = this.computeInsideWalkDist(spawn.pos);
    const sources = this.room.find(FIND_SOURCES);
    const controller = this.room.controller;

    const existingExtKeys = new Set<number>();
    for (const s of this.room.find(FIND_MY_STRUCTURES, { filter: st => st.structureType === STRUCTURE_EXTENSION })) {
      existingExtKeys.add(s.pos.y * 50 + s.pos.x);
    }
    for (const s of this.room.find(FIND_CONSTRUCTION_SITES, { filter: st => st.structureType === STRUCTURE_EXTENSION })) {
      existingExtKeys.add(s.pos.y * 50 + s.pos.x);
    }

    const centers: { x: number; y: number; dist: number; manhattan: number }[] = [];
    for (let y = 4; y <= 45; y++) {
      for (let x = 4; x <= 45; x++) {
        const d = insideWalkDist[y * 50 + x];
        if (d < 2 || d > 18) {
          continue;
        }
        const manhattan = Math.abs(x - spawn.pos.x) + Math.abs(y - spawn.pos.y);
        centers.push({ dist: d, manhattan, x, y });
      }
    }
    centers.sort((a, b) => a.dist - b.dist || a.manhattan - b.manhattan);

    const podRoads = new Set<number>();
    const podExts = new Set<number>();
    const result: { x: number; y: number }[] = [];

    const isWalkableRoadSlot = (rx: number, ry: number): boolean => {
      if (rx <= 2 || rx >= 47 || ry <= 2 || ry >= 47) {
        return false;
      }
      const key = ry * 50 + rx;
      if (insideWalkDist[key] < 0 || podExts.has(key) || (reservedKeys && reservedKeys.has(key))) {
        return false;
      }
      if (rx === spawn.pos.x && ry === spawn.pos.y) {
        return false;
      }
      const structs = this.room.lookForAt(LOOK_STRUCTURES, rx, ry);
      if (structs.some(s => s.structureType !== STRUCTURE_ROAD && s.structureType !== STRUCTURE_RAMPART)) {
        return false;
      }
      const sites = this.room.lookForAt(LOOK_CONSTRUCTION_SITES, rx, ry);
      if (sites.some(s => s.structureType !== STRUCTURE_ROAD && s.structureType !== STRUCTURE_RAMPART)) {
        return false;
      }
      return true;
    };

    for (const c of centers) {
      if (result.length >= 60) {
        break;
      }

      let validPod = true;
      for (const [dx, dy] of FLOWER_ROAD_OFFSETS) {
        if (!isWalkableRoadSlot(c.x + dx, c.y + dy)) {
          validPod = false;
          break;
        }
      }
      if (!validPod) {
        continue;
      }

      const podUnbuilt: { x: number; y: number }[] = [];
      for (const [dx, dy] of FLOWER_EXT_OFFSETS) {
        const ex = c.x + dx;
        const ey = c.y + dy;
        if (ex <= 2 || ex >= 47 || ey <= 2 || ey >= 47) {
          validPod = false;
          break;
        }
        const key = ey * 50 + ex;
        if (
          insideWalkDist[key] < 0 ||
          podRoads.has(key) ||
          podExts.has(key) ||
          (reservedKeys && reservedKeys.has(key)) ||
          spawn.pos.inRangeTo(ex, ey, 1) ||
          sources.some(src => src.pos.inRangeTo(ex, ey, 2)) ||
          (controller && controller.pos.inRangeTo(ex, ey, 2))
        ) {
          validPod = false;
          break;
        }
        if (existingExtKeys.has(key)) {
          continue;
        }
        if (!this.isBuildableTile(ex, ey, true)) {
          validPod = false;
          break;
        }
        podUnbuilt.push({ x: ex, y: ey });
      }

      if (!validPod) {
        continue;
      }

      for (const [dx, dy] of FLOWER_ROAD_OFFSETS) {
        podRoads.add((c.y + dy) * 50 + (c.x + dx));
      }
      for (const [dx, dy] of FLOWER_EXT_OFFSETS) {
        podExts.add((c.y + dy) * 50 + (c.x + dx));
      }
      for (const pos of podUnbuilt) {
        result.push(pos);
      }
    }

    // Fallback to checkerboard tiles for any tight rocky corners once pods are exhausted
    if (result.length < 60) {
      const checker = this.getCheckerboardCandidates(spawn, reservedKeys);
      for (const pos of checker) {
        const key = pos.y * 50 + pos.x;
        if (!podRoads.has(key) && !podExts.has(key)) {
          result.push(pos);
        }
      }
    }

    return result;
  }

  private updateBuildPreview(spawn: StructureSpawn, controller: StructureController, rcl: number): void {
    const targetRcl = Math.min(8, rcl + 1);
    const items: BuildPreviewItem[] = [];
    const reserved = this.getReservedBaseKeys();
    const basePlan = this.room.memory.basePlan;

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
        const pos =
          (basePlan?.controllerLink && this.isBuildableTile(basePlan.controllerLink.x, basePlan.controllerLink.y, false)
            ? basePlan.controllerLink
            : null) ?? this.findNearbyBuildableTile(controller.pos, 2, spawn.pos, reserved);
        if (pos) {
          items.push({ type: STRUCTURE_LINK, x: pos.x, y: pos.y });
          reserved.add(pos.y * 50 + pos.x);
          linksRemaining -= 1;
        }
      }
      const storageRef = this.room.storage
        ? this.room.storage.pos
        : basePlan?.storage
          ? new RoomPosition(basePlan.storage.x, basePlan.storage.y, this.room.name)
          : null;
      if (linksRemaining > 0 && storageRef && !hasLinkNear(storageRef, 2)) {
        const pos =
          (basePlan?.storageLink && this.isBuildableTile(basePlan.storageLink.x, basePlan.storageLink.y, false)
            ? basePlan.storageLink
            : null) ??
          this.findNearbyBuildableTile(storageRef, 1, spawn.pos, reserved) ??
          this.findNearbyBuildableTile(storageRef, 2, spawn.pos, reserved);
        if (pos) {
          items.push({ type: STRUCTURE_LINK, x: pos.x, y: pos.y });
          reserved.add(pos.y * 50 + pos.x);
          linksRemaining -= 1;
        }
      }
      if (linksRemaining > 0) {
        const refPos = storageRef ?? spawn.pos;
        const sources = this.room.find(FIND_SOURCES).sort((a, b) => refPos.getRangeTo(b.pos) - refPos.getRangeTo(a.pos));
        for (const source of sources) {
          if (linksRemaining <= 0) {
            break;
          }
          if (hasLinkNear(source.pos, 2)) {
            continue;
          }
          const plannedSrc = basePlan?.sourceLinks?.find(sl => sl.sourceId === source.id);
          const containers = source.pos.findInRange<StructureContainer>(FIND_STRUCTURES, 1, {
            filter: (s): s is StructureContainer => s.structureType === STRUCTURE_CONTAINER
          });
          const anchor = containers.length > 0 ? containers[0].pos : source.pos;
          const pos =
            (plannedSrc && this.isBuildableTile(plannedSrc.x, plannedSrc.y, false) ? plannedSrc : null) ??
            this.findNearbyBuildableTile(anchor, 1, spawn.pos, reserved);
          if (pos) {
            items.push({ type: STRUCTURE_LINK, x: pos.x, y: pos.y });
            reserved.add(pos.y * 50 + pos.x);
            linksRemaining -= 1;
          }
        }
      }
    }

    // 2. Extensions in 5-extension flower pods (with checkerboard fallback)
    if (targetRcl >= 2) {
      const extCandidates = this.getExtensionFlowerCandidates(spawn, reserved);
      let remExt = CONTROLLER_STRUCTURES[STRUCTURE_EXTENSION][targetRcl] - countOf(STRUCTURE_EXTENSION);
      for (let i = 0; i < extCandidates.length && remExt > 0; i++) {
        const pos = extCandidates[i];
        items.push({ type: STRUCTURE_EXTENSION, x: pos.x, y: pos.y });
        reserved.add(pos.y * 50 + pos.x);
        remExt -= 1;
      }
    }

    // 3. Remaining checkerboard structures: Towers -> Storage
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

    if (targetRcl >= 3) {
      takeCheckerboard(STRUCTURE_TOWER, CONTROLLER_STRUCTURES[STRUCTURE_TOWER][targetRcl]);
    }
    if (targetRcl >= 4 && countOf(STRUCTURE_STORAGE) === 0) {
      const storPos =
        (basePlan?.storage && this.isBuildableTile(basePlan.storage.x, basePlan.storage.y, false)
          ? basePlan.storage
          : null) ?? (candIdx < candidates.length ? candidates[candIdx++] : null);
      if (storPos) {
        items.push({ type: STRUCTURE_STORAGE, x: storPos.x, y: storPos.y });
        reserved.add(storPos.y * 50 + storPos.x);
      }
    }
    if (targetRcl >= 6) {
      if (countOf(STRUCTURE_TERMINAL) === 0) {
        const termPos =
          (basePlan?.terminal && this.isBuildableTile(basePlan.terminal.x, basePlan.terminal.y, false)
            ? basePlan.terminal
            : null) ??
          (this.room.storage
            ? this.findNearbyBuildableTile(this.room.storage.pos, 2, spawn.pos, reserved)
            : null) ??
          (candIdx < candidates.length ? candidates[candIdx++] : null);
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
      const labCluster = this.room.memory.labCluster;
      if (labCluster) {
        const maxLabs = CONTROLLER_STRUCTURES[STRUCTURE_LAB][targetRcl];
        let labsRemaining = maxLabs - countOf(STRUCTURE_LAB);
        for (const [dx, dy] of LAB_STAMP_OFFSETS) {
          if (labsRemaining <= 0) {
            break;
          }
          const lx = labCluster.x + dx;
          const ly = labCluster.y + dy;
          if (this.isBuildableTile(lx, ly, false)) {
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

    const basePlan = this.room.memory.basePlan;
    const hasLinkNear = (pos: RoomPosition, range: number): boolean =>
      existingLinks.some(l => l.pos.inRangeTo(pos, range)) || existingSites.some(s => s.pos.inRangeTo(pos, range));

    // 1. Controller Link (within range 2 of controller, near spawn direction)
    if (remaining > 0 && sites < MAX_CONCURRENT_SITES && !hasLinkNear(controller.pos, 3)) {
      const pos =
        (basePlan?.controllerLink && this.isBuildableTile(basePlan.controllerLink.x, basePlan.controllerLink.y, false)
          ? basePlan.controllerLink
          : null) ?? this.findNearbyBuildableTile(controller.pos, 2, spawn.pos);
      if (pos && this.room.createConstructionSite(pos.x, pos.y, STRUCTURE_LINK) === OK) {
        remaining -= 1;
        sites += 1;
      }
    }

    // 2. Storage Link (prefer range 1 adjacent to storage for zero-walk hauler transfers, fallback to range 2)
    if (remaining > 0 && sites < MAX_CONCURRENT_SITES && this.room.storage && !hasLinkNear(this.room.storage.pos, 2)) {
      const pos =
        (basePlan?.storageLink && this.isBuildableTile(basePlan.storageLink.x, basePlan.storageLink.y, false)
          ? basePlan.storageLink
          : null) ??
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
      const plannedSrc = basePlan?.sourceLinks?.find(sl => sl.sourceId === source.id);
      const containers = source.pos.findInRange<StructureContainer>(FIND_STRUCTURES, 1, {
        filter: (s): s is StructureContainer => s.structureType === STRUCTURE_CONTAINER
      });
      const anchor = containers.length > 0 ? containers[0].pos : source.pos;
      const pos =
        (plannedSrc && this.isBuildableTile(plannedSrc.x, plannedSrc.y, false) ? plannedSrc : null) ??
        this.findNearbyBuildableTile(anchor, 1, spawn.pos);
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

    const planned = this.room.memory.basePlan?.terminal;
    if (planned && this.isBuildableTile(planned.x, planned.y, false)) {
      if (this.room.createConstructionSite(planned.x, planned.y, STRUCTURE_TERMINAL) === OK) {
        return activeSites + 1;
      }
    }

    const reservedKeys = this.getReservedBaseKeys();
    const pos =
      (this.room.storage ? this.findNearbyBuildableTile(this.room.storage.pos, 2, spawn.pos, reservedKeys) : null) ??
      this.getCheckerboardCandidates(spawn, reservedKeys)[0];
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

  private getBasePlanKeys(): Set<number> {
    const keys = new Set<number>();
    const bp = this.room.memory.basePlan;
    if (bp) {
      if (bp.storage) {
        keys.add(bp.storage.y * 50 + bp.storage.x);
      }
      if (bp.storageLink) {
        keys.add(bp.storageLink.y * 50 + bp.storageLink.x);
      }
      if (bp.terminal) {
        keys.add(bp.terminal.y * 50 + bp.terminal.x);
      }
      if (bp.controllerLink) {
        keys.add(bp.controllerLink.y * 50 + bp.controllerLink.x);
      }
      if (bp.sourceLinks) {
        for (const sl of bp.sourceLinks) {
          keys.add(sl.y * 50 + sl.x);
        }
      }
    }
    return keys;
  }

  private getReservedBaseKeys(includeLabCorridor = true): Set<number> {
    const keys = this.getBasePlanKeys();
    const cluster = this.room.memory.labCluster;
    if (cluster) {
      for (const [dx, dy] of LAB_STAMP_OFFSETS) {
        keys.add((cluster.y + dy) * 50 + (cluster.x + dx));
      }
      if (includeLabCorridor) {
        for (const [dx, dy] of LAB_CORRIDOR_OFFSETS) {
          keys.add((cluster.y + dy) * 50 + (cluster.x + dx));
        }
      }
    }
    return keys;
  }

  /**
   * Computes and persists the full upfront base blueprint at RCL 1+:
   * tight Storage + Storage Link + Terminal hub near Spawn, Controller Link, Source Links,
   * and the compact 10-Lab cluster right next to the Storage/Terminal hub.
   */
  private ensureBasePlan(spawn: StructureSpawn, controller: StructureController): RoomBasePlan {
    const insideWalkDist = this.computeInsideWalkDist(spawn.pos);
    const existing = this.room.memory.basePlan;
    if (existing) {
      if (existing.controllerLink) {
        const hasBuiltLink = this.room
          .lookForAt(LOOK_STRUCTURES, existing.controllerLink.x, existing.controllerLink.y)
          .some(s => s.structureType === STRUCTURE_LINK);
        const blocked = this.room
          .lookForAt(LOOK_STRUCTURES, existing.controllerLink.x, existing.controllerLink.y)
          .some(s => s.structureType !== STRUCTURE_ROAD && s.structureType !== STRUCTURE_RAMPART && s.structureType !== STRUCTURE_LINK);
        const outsideWalls = insideWalkDist[existing.controllerLink.y * 50 + existing.controllerLink.x] < 0;
        if (!hasBuiltLink && (blocked || outsideWalls)) {
          const replacement = this.findNearbyBuildableTile(
            controller.pos,
            2,
            spawn.pos,
            this.getReservedBaseKeys(),
            insideWalkDist
          );
          if (replacement) {
            existing.controllerLink = { x: replacement.x, y: replacement.y };
          }
        }
      }
      this.ensureLabCluster(spawn);
      return existing;
    }

    const plan: RoomBasePlan = {};
    const taken = new Set<number>();

    // 1. Storage: lock to existing Storage if already built, otherwise pick the best open hub tile near Spawn
    //    that has space for both an adjacent Storage Link (range 1) and a nearby Terminal (range 1-2)
    let storagePos: RoomPosition | null = null;
    if (this.room.storage) {
      storagePos = this.room.storage.pos;
      plan.storage = { x: storagePos.x, y: storagePos.y };
      taken.add(storagePos.y * 50 + storagePos.x);
    } else {
      const candidates = this.getCheckerboardCandidates(spawn);
      for (const cand of candidates) {
        const candPos = new RoomPosition(cand.x, cand.y, this.room.name);
        const tempTaken = new Set<number>([cand.y * 50 + cand.x]);
        const linkSpot = this.findNearbyBuildableTile(candPos, 1, spawn.pos, tempTaken, insideWalkDist);
        if (!linkSpot) {
          continue;
        }
        tempTaken.add(linkSpot.y * 50 + linkSpot.x);
        const termSpot =
          this.findNearbyBuildableTile(candPos, 1, spawn.pos, tempTaken, insideWalkDist) ??
          this.findNearbyBuildableTile(candPos, 2, spawn.pos, tempTaken, insideWalkDist);
        if (!termSpot) {
          continue;
        }
        storagePos = candPos;
        plan.storage = { x: candPos.x, y: candPos.y };
        plan.storageLink = { x: linkSpot.x, y: linkSpot.y };
        plan.terminal = { x: termSpot.x, y: termSpot.y };
        taken.add(candPos.y * 50 + candPos.x);
        taken.add(linkSpot.y * 50 + linkSpot.x);
        taken.add(termSpot.y * 50 + termSpot.x);
        break;
      }
      if (!storagePos && candidates.length > 0) {
        storagePos = new RoomPosition(candidates[0].x, candidates[0].y, this.room.name);
        plan.storage = { x: storagePos.x, y: storagePos.y };
        taken.add(storagePos.y * 50 + storagePos.x);
      }
    }

    // 2. Storage Link & Terminal (if Storage was already built or fallback needed)
    if (storagePos) {
      if (!plan.storageLink) {
        const existingStorageLink = this.room
          .find(FIND_MY_STRUCTURES, { filter: s => s.structureType === STRUCTURE_LINK })
          .find(l => l.pos.inRangeTo(storagePos as RoomPosition, 2));
        if (existingStorageLink) {
          plan.storageLink = { x: existingStorageLink.pos.x, y: existingStorageLink.pos.y };
          taken.add(existingStorageLink.pos.y * 50 + existingStorageLink.pos.x);
        } else {
          const linkSpot =
            this.findNearbyBuildableTile(storagePos, 1, spawn.pos, taken, insideWalkDist) ??
            this.findNearbyBuildableTile(storagePos, 2, spawn.pos, taken, insideWalkDist);
          if (linkSpot) {
            plan.storageLink = { x: linkSpot.x, y: linkSpot.y };
            taken.add(linkSpot.y * 50 + linkSpot.x);
          }
        }
      }

      if (!plan.terminal) {
        if (this.room.terminal) {
          plan.terminal = { x: this.room.terminal.pos.x, y: this.room.terminal.pos.y };
          taken.add(this.room.terminal.pos.y * 50 + this.room.terminal.pos.x);
        } else {
          const termSpot =
            this.findNearbyBuildableTile(storagePos, 1, spawn.pos, taken, insideWalkDist) ??
            this.findNearbyBuildableTile(storagePos, 2, spawn.pos, taken, insideWalkDist) ??
            this.getCheckerboardCandidates(spawn, taken)[0];
          if (termSpot) {
            plan.terminal = { x: termSpot.x, y: termSpot.y };
            taken.add(termSpot.y * 50 + termSpot.x);
          }
        }
      }
    }

    // 3. Controller Link (within range 2 of controller, reachable inside walls from spawn)
    const existingCtrlLink = this.room
      .find(FIND_MY_STRUCTURES, { filter: s => s.structureType === STRUCTURE_LINK })
      .find(l => l.pos.inRangeTo(controller.pos, 3));
    if (existingCtrlLink) {
      plan.controllerLink = { x: existingCtrlLink.pos.x, y: existingCtrlLink.pos.y };
      taken.add(existingCtrlLink.pos.y * 50 + existingCtrlLink.pos.x);
    } else {
      const ctrlSpot = this.findNearbyBuildableTile(controller.pos, 2, spawn.pos, taken, insideWalkDist);
      if (ctrlSpot) {
        plan.controllerLink = { x: ctrlSpot.x, y: ctrlSpot.y };
        taken.add(ctrlSpot.y * 50 + ctrlSpot.x);
      }
    }

    // 4. Source Links (sorted farthest from Storage first)
    const refPos = storagePos ?? spawn.pos;
    const sources = this.room.find(FIND_SOURCES).sort((a, b) => refPos.getRangeTo(b.pos) - refPos.getRangeTo(a.pos));
    const sourceLinks: { x: number; y: number; sourceId: Id<Source> }[] = [];
    for (const source of sources) {
      const existingSrcLink = this.room
        .find(FIND_MY_STRUCTURES, { filter: s => s.structureType === STRUCTURE_LINK })
        .find(l => l.pos.inRangeTo(source.pos, 2));
      if (existingSrcLink) {
        sourceLinks.push({ sourceId: source.id, x: existingSrcLink.pos.x, y: existingSrcLink.pos.y });
        taken.add(existingSrcLink.pos.y * 50 + existingSrcLink.pos.x);
        continue;
      }
      const containers = source.pos.findInRange<StructureContainer>(FIND_STRUCTURES, 1, {
        filter: (s): s is StructureContainer => s.structureType === STRUCTURE_CONTAINER
      });
      const containerPos = containers.length > 0 ? containers[0].pos : this.findAdjacentTileToward(source.pos, spawn.pos);
      if (containerPos) {
        taken.add(containerPos.y * 50 + containerPos.x);
      }
      const anchor = containerPos ?? source.pos;
      const srcSpot = this.findNearbyBuildableTile(anchor, 1, spawn.pos, taken, insideWalkDist);
      if (srcSpot) {
        sourceLinks.push({ sourceId: source.id, x: srcSpot.x, y: srcSpot.y });
        taken.add(srcSpot.y * 50 + srcSpot.x);
      }
    }
    if (sourceLinks.length > 0) {
      plan.sourceLinks = sourceLinks;
    }

    this.room.memory.basePlan = plan;

    // 5. Immediately reserve the compact 4x4 10-Lab cluster next to the planned Storage/Terminal hub
    this.ensureLabCluster(spawn);

    return plan;
  }

  /**
   * Finds and persists a compact 4x4 10-lab footprint inside the room's planned walls near Storage/Spawn.
   */
  private ensureLabCluster(spawn: StructureSpawn): LabClusterAnchor | undefined {
    const existing = this.room.memory.labCluster;
    if (existing) {
      const hasAnyBuiltLab = this.room.find(FIND_MY_STRUCTURES, { filter: s => s.structureType === STRUCTURE_LAB }).length > 0;
      if (hasAnyBuiltLab) {
        return existing;
      }
      const corridorBlocked = LAB_CORRIDOR_OFFSETS.some(([dx, dy]) =>
        this.room
          .lookForAt(LOOK_STRUCTURES, existing.x + dx, existing.y + dy)
          .some(s => s.structureType !== STRUCTURE_ROAD && s.structureType !== STRUCTURE_RAMPART)
      );
      const stampBlocked = LAB_STAMP_OFFSETS.some(([dx, dy]) =>
        this.room
          .lookForAt(LOOK_STRUCTURES, existing.x + dx, existing.y + dy)
          .some(s => s.structureType !== STRUCTURE_ROAD && s.structureType !== STRUCTURE_RAMPART && s.structureType !== STRUCTURE_LAB)
      );
      if (!corridorBlocked && !stampBlocked) {
        return existing;
      }
      delete this.room.memory.labCluster;
    }

    const terrain = this.room.getTerrain();
    const sources = this.room.find(FIND_SOURCES);
    const controller = this.room.controller;
    const minerals = this.room.find(FIND_MINERALS);
    const plannedWallKeys = new Set<number>(
      (this.room.memory.wallPlan?.tiles ?? []).map(t => t.y * 50 + t.x)
    );
    const basePlanKeys = this.getBasePlanKeys();

    // Never place the 4x4 lab cluster across main Spawn <-> Controller or Spawn <-> Source corridors
    const corePathKeys = new Set<number>([spawn.pos.y * 50 + spawn.pos.x]);
    const pathTargets: RoomPosition[] = sources.map(s => s.pos);
    if (controller) {
      pathTargets.push(controller.pos);
    }
    for (const targetPos of pathTargets) {
      const path = spawn.pos.findPathTo(targetPos, { ignoreCreeps: true, range: 1 });
      for (const step of path) {
        corePathKeys.add(step.y * 50 + step.x);
      }
    }

    const plannedStor = this.room.memory.basePlan?.storage;
    const anchorPos = this.room.storage
      ? this.room.storage.pos
      : plannedStor
        ? new RoomPosition(plannedStor.x, plannedStor.y, this.room.name)
        : spawn.pos;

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

    const isValidAnchor = (ox: number, oy: number, disallowRoad: boolean, avoidCorePaths: boolean): boolean => {
      if (ox < 3 || ox > 43 || oy < 3 || oy > 43) {
        return false;
      }
      for (const [dx, dy] of LAB_STAMP_OFFSETS) {
        const x = ox + dx;
        const y = oy + dy;
        const key = y * 50 + x;
        if (!insideKeys.has(key) || plannedWallKeys.has(key) || basePlanKeys.has(key)) {
          return false;
        }
        if (avoidCorePaths && corePathKeys.has(key)) {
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
        const cKey = y * 50 + x;
        if (terrain.get(x, y) === TERRAIN_MASK_WALL || plannedWallKeys.has(cKey) || basePlanKeys.has(cKey)) {
          return false;
        }
        const structs = this.room.lookForAt(LOOK_STRUCTURES, x, y);
        if (structs.some(s => s.structureType !== STRUCTURE_ROAD && s.structureType !== STRUCTURE_RAMPART)) {
          return false;
        }
      }
      return true;
    };

    const search = (disallowRoad: boolean, avoidCorePaths: boolean): LabClusterAnchor | undefined => {
      let best: LabClusterAnchor | undefined;
      let bestScore = Number.MAX_SAFE_INTEGER;
      for (let oy = 3; oy <= 43; oy++) {
        for (let ox = 3; ox <= 43; ox++) {
          if (!isValidAnchor(ox, oy, disallowRoad, avoidCorePaths)) {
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

    const chosen = search(true, true) ?? search(false, true) ?? search(true, false) ?? search(false, false);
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
      if (!this.isBuildableTile(x, y, false)) {
        continue;
      }
      if (this.room.createConstructionSite(x, y, STRUCTURE_LAB) === OK) {
        remaining -= 1;
        sites += 1;
      }
    }

    return sites;
  }

  private computeInsideWalkDist(origin: RoomPosition): Int16Array {
    const dist = new Int16Array(2500).fill(-1);
    const terrain = this.room.getTerrain();
    const plannedWallKeys = new Set<number>(
      (this.room.memory.wallPlan?.tiles ?? []).map(t => t.y * 50 + t.x)
    );
    const startKey = origin.y * 50 + origin.x;
    dist[startKey] = 0;
    const queue: number[] = [startKey];
    let head = 0;

    while (head < queue.length) {
      const k = queue[head++];
      const d = dist[k];
      const cx = k % 50;
      const cy = Math.floor(k / 50);

      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          if (dx === 0 && dy === 0) {
            continue;
          }
          const nx = cx + dx;
          const ny = cy + dy;
          if (nx < 1 || nx > 48 || ny < 1 || ny > 48) {
            continue;
          }
          const nk = ny * 50 + nx;
          if (dist[nk] !== -1) {
            continue;
          }
          if (terrain.get(nx, ny) === TERRAIN_MASK_WALL || plannedWallKeys.has(nk)) {
            continue;
          }
          dist[nk] = d + 1;
          queue.push(nk);
        }
      }
    }

    return dist;
  }

  private findNearbyBuildableTile(
    anchor: RoomPosition,
    radius: number,
    toward: RoomPosition,
    reservedKeys?: Set<number>,
    insideWalkDist?: Int16Array
  ): RoomPosition | null {
    const walkDist = insideWalkDist ?? this.computeInsideWalkDist(toward);
    let bestInsidePos: RoomPosition | null = null;
    let bestInsideDist = Number.MAX_SAFE_INTEGER;
    let bestFallbackPos: RoomPosition | null = null;
    let bestFallbackDist = Number.MAX_SAFE_INTEGER;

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
        const key = y * 50 + x;
        if (reservedKeys && reservedKeys.has(key)) {
          continue;
        }
        if (!this.isBuildableTile(x, y, true)) {
          continue;
        }
        const wDist = walkDist[key];
        if (wDist >= 0) {
          if (wDist < bestInsideDist) {
            bestInsideDist = wDist;
            bestInsidePos = new RoomPosition(x, y, this.room.name);
          }
        } else {
          const dist = toward.getRangeTo(x, y);
          if (dist < bestFallbackDist) {
            bestFallbackDist = dist;
            bestFallbackPos = new RoomPosition(x, y, this.room.name);
          }
        }
      }
    }

    return bestInsidePos ?? bestFallbackPos;
  }

  private getReservedPlannedKeys(): Set<number> {
    const keys = this.getReservedBaseKeys(false);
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

        // Keep even-parity tiles free for checkerboard buildings unless this tile is a flower-pod center
        const isOddParity = Math.abs(nx - spawn.pos.x + (ny - spawn.pos.y)) % 2 === 1;
        if (!isOddParity) {
          const adjExts = coreStructs.filter(
            cs =>
              cs.structureType === STRUCTURE_EXTENSION &&
              Math.max(Math.abs(cs.pos.x - nx), Math.abs(cs.pos.y - ny)) <= 1
          ).length;
          if (adjExts < 3) {
            continue;
          }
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
