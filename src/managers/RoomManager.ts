import { RoleTargets, SpawnManager } from "managers/SpawnManager";
import { LabManager } from "managers/LabManager";
import { LinkManager } from "managers/LinkManager";
import { RoomCache } from "utils/RoomCache";
import { RoomPlanner } from "managers/RoomPlanner";
import { TerminalManager } from "managers/TerminalManager";
import { WallPlanner } from "managers/WallPlanner";

export const WALL_REPAIR_CAP = 50000;
export const TOWER_WALL_EMERGENCY_CAP = 5000;
export const RAMPART_CATCHUP_LAG = 25000;

export function getPlannedWallKeys(room: Room): Set<number> | null {
  const plannedTiles = room.memory?.wallPlan?.tiles;
  if (!plannedTiles || plannedTiles.length === 0) {
    return null;
  }
  return new Set<number>(plannedTiles.map(t => t.y * 50 + t.x));
}

export function isManagedWall(s: Structure, plannedWallKeys: Set<number> | null): boolean {
  if (s.structureType !== STRUCTURE_WALL && s.structureType !== STRUCTURE_RAMPART) {
    return false;
  }
  return !plannedWallKeys || s.structureType === STRUCTURE_RAMPART || plannedWallKeys.has(s.pos.y * 50 + s.pos.x);
}

/**
 * Returns the minimum HP among managed constructed walls in the room (0 if none exist).
 * Used to keep decaying ramparts matched to the surrounding wall perimeter.
 */
export function getMinManagedWallHits(room: Room, structures: Structure[]): number {
  const plannedWallKeys = getPlannedWallKeys(room);
  let minHits = Infinity;
  for (const s of structures) {
    if (
      s.structureType === STRUCTURE_WALL &&
      (!plannedWallKeys || plannedWallKeys.has(s.pos.y * 50 + s.pos.x)) &&
      s.hits !== undefined &&
      s.hits < minHits
    ) {
      minHits = s.hits;
    }
  }
  return minHits === Infinity ? 0 : minHits;
}

/**
 * Target HP that idle towers maintain on ramparts so decay never leaves ramparts weaker than walls.
 */
export function getRampartUpkeepTarget(room: Room, structures: Structure[]): number {
  return Math.max(WALL_REPAIR_CAP, getMinManagedWallHits(room, structures));
}

/**
 * Dynamic wall & rampart HP target scaled by RCL and Storage energy reserves.
 * Builders fortify cheaply at 100 HP/energy; towers stay capped at 5k-50k maintenance.
 */
export function getWallRepairTarget(room: Room): number {
  const rcl = room.controller ? room.controller.level : 0;
  const storageEnergy = room.storage ? room.storage.store[RESOURCE_ENERGY] : 0;

  const overflowing = Boolean(room.memory?.energyOverflow);

  if (rcl < 3 || storageEnergy < 50000) {
    return WALL_REPAIR_CAP;
  }
  if (rcl < 5) {
    return storageEnergy >= 300000 ? 500000 : WALL_REPAIR_CAP;
  }
  if (rcl === 5) {
    if (storageEnergy >= 400000 || overflowing) {
      return 2000000;
    }
    if (storageEnergy >= 150000) {
      return 500000;
    }
    return 200000;
  }
  if (rcl === 6) {
    if (storageEnergy >= 400000 || overflowing) {
      return 3000000;
    }
    if (storageEnergy >= 150000) {
      return 1000000;
    }
    return 300000;
  }
  // RCL 7-8
  if (storageEnergy >= 400000 || overflowing) {
    return 5000000;
  }
  if (storageEnergy >= 150000) {
    return 3000000;
  }
  return 1000000;
}

/**
 * Automated Safe Mode failsafe: triggers if a player hostile breaches inside the base and damages
 * or closes within range 3 of Spawn, Storage, Terminal, or Towers, or if an unguarded Spawn is critically threatened.
 */
export function shouldActivateSafeMode(
  room: Room,
  hostiles: Creep[],
  myStructures: AnyOwnedStructure[],
  myCreeps: Creep[]
): boolean {
  if (hostiles.length === 0) {
    return false;
  }

  const coreStructures = myStructures.filter(
    s =>
      s.structureType === STRUCTURE_SPAWN ||
      s.structureType === STRUCTURE_STORAGE ||
      s.structureType === STRUCTURE_TERMINAL ||
      s.structureType === STRUCTURE_TOWER
  );
  const spawns = coreStructures.filter(s => s.structureType === STRUCTURE_SPAWN);
  const armedPlayerHostiles = hostiles.filter(
    h =>
      h.owner &&
      h.owner.username !== "Invader" &&
      (h.getActiveBodyparts(ATTACK) > 0 ||
        h.getActiveBodyparts(RANGED_ATTACK) > 0 ||
        h.getActiveBodyparts(WORK) > 0 ||
        h.getActiveBodyparts(CLAIM) > 0)
  );

  if (armedPlayerHostiles.length > 0) {
    const coreDamaged = coreStructures.some(
      s => s.hits < s.hitsMax && armedPlayerHostiles.some(h => s.pos.inRangeTo(h.pos, 4))
    );
    const coreBreached = coreStructures.some(s => armedPlayerHostiles.some(h => s.pos.inRangeTo(h.pos, 3)));
    if (coreDamaged || coreBreached) {
      return true;
    }
  }

  // Fallback for early RCL rooms without towers/defenders when Spawn is directly threatened
  const activeTowers = myStructures.filter(
    s => s.structureType === STRUCTURE_TOWER && s.store[RESOURCE_ENERGY] >= 10
  );
  const defenders = myCreeps.filter(c => c.memory.role === "defender");
  const spawnCriticallyThreatened =
    spawns.some(s => s.hits < s.hitsMax * 0.8) ||
    (room.memory?.defcon >= 2 &&
      activeTowers.length === 0 &&
      defenders.length === 0 &&
      hostiles.some(h => spawns.some(s => s.pos.inRangeTo(h.pos, 3))));

  return spawnCriticallyThreatened;
}

function towerDamageAtRange(range: number): number {
  if (range <= 5) {
    return 600;
  }
  if (range >= 20) {
    return 150;
  }
  return 600 - (range - 5) * 30;
}

/**
 * Selects a single priority hostile for ALL room towers to focus-fire simultaneously.
 * Scores each hostile by net DPS (combined tower damage minus nearby hostile healing),
 * favoring killable targets, healers, and lowest remaining HP.
 */
export function pickTowerFocusTarget(towers: StructureTower[], hostiles: Creep[]): Creep | null {
  if (hostiles.length === 0) {
    return null;
  }
  const activeTowers = towers.filter(t => t.store[RESOURCE_ENERGY] >= 10);
  if (activeTowers.length === 0) {
    return null;
  }

  let bestTarget = hostiles[0];
  let bestScore = -Number.MAX_SAFE_INTEGER;

  for (const h of hostiles) {
    let totalDps = 0;
    for (const t of activeTowers) {
      totalDps += towerDamageAtRange(t.pos.getRangeTo(h));
    }

    // Estimate incoming healing on this hostile from itself and nearby enemy healers
    let estHeal = 0;
    for (const other of hostiles) {
      const dist = other.pos.getRangeTo(h);
      if (dist > 3) {
        continue;
      }
      const perPart = dist <= 1 ? 12 : 4;
      for (const part of other.body) {
        if (part.type === HEAL && part.hits > 0) {
          const mult = part.boost === "XLHO2" ? 4 : part.boost === "LHO2" ? 3 : part.boost === "LO" ? 2 : 1;
          estHeal += perPart * mult;
        }
      }
    }

    const netDps = totalDps - estHeal;
    const isHealer = h.body.some(p => p.type === HEAL && p.hits > 0) ? 1 : 0;
    const score = (netDps > 0 ? 100000 + netDps * 10 : netDps) + isHealer * 500 - h.hits * 0.01;
    if (score > bestScore) {
      bestScore = score;
      bestTarget = h;
    }
  }

  return bestTarget;
}

export class RoomManager {
  private room: Room;
  private spawnManager: SpawnManager;
  private roomPlanner: RoomPlanner;
  private linkManager: LinkManager;
  private terminalManager: TerminalManager;
  private labManager: LabManager;
  private wallPlanner: WallPlanner;

  public constructor(room: Room) {
    this.room = room;
    this.spawnManager = new SpawnManager(room);
    this.roomPlanner = new RoomPlanner(room);
    this.linkManager = new LinkManager(room);
    this.terminalManager = new TerminalManager(room);
    this.labManager = new LabManager(room);
    this.wallPlanner = new WallPlanner(room);
  }

  public run(): void {
    this.initMemory();
    this.updateRoomState();
    this.checkSafeMode();

    // If an inherited hostile Storage is completely drained at RCL 4+, destroy it so we can build our own
    if (
      this.room.storage &&
      !this.room.storage.my &&
      this.room.storage.store.getUsedCapacity() === 0 &&
      this.room.controller &&
      this.room.controller.level >= 4
    ) {
      this.room.storage.destroy();
    }

    this.wallPlanner.ensurePlan();
    this.roomPlanner.run();
    this.wallPlanner.run();
    this.linkManager.run();
    this.terminalManager.run();
    this.labManager.run();
    this.runTowers();
    this.spawnManager.run();
    this.drawHud();
    this.wallPlanner.drawPreview();
    this.roomPlanner.drawPreview();
  }

  private initMemory(): void {
    const mem = this.room.memory;
    if (mem.defcon === undefined) {
      mem.defcon = 0;
    }
    if (mem.roomqueue === undefined) {
      mem.roomqueue = [];
    }
    if (mem.creepAllocation === undefined) {
      mem.creepAllocation = {};
    }
    if (mem.containerSource === undefined) {
      mem.containerSource = {};
    }
    if (mem.energyThreshold === undefined) {
      mem.energyThreshold = 300;
    }
    if (mem.lowEnergyMode === undefined) {
      mem.lowEnergyMode = false;
    }
  }

  private updateRoomState(): void {
    const cache = RoomCache.get(this.room);
    const hostiles = cache.hostiles;
    let defcon = 0;

    if (hostiles.length > 0) {
      defcon = 1;
      const spawns = cache.spawns;
      const armedHostiles = hostiles.filter(
        h =>
          h.getActiveBodyparts(ATTACK) > 0 ||
          h.getActiveBodyparts(RANGED_ATTACK) > 0 ||
          h.getActiveBodyparts(WORK) > 0
      );

      const threateningSpawn = armedHostiles.some(h => spawns.some(s => s.pos.inRangeTo(h.pos, 8)));
      const spawnDamaged = spawns.some(s => s.hits < s.hitsMax);
      if (threateningSpawn || spawnDamaged) {
        defcon = 2;
      }
    }

    this.room.memory.defcon = defcon;

    const storedEnergy = this.room.storage ? this.room.storage.store[RESOURCE_ENERGY] : this.room.energyAvailable;
    this.room.memory.energyLevel = storedEnergy;
    this.room.memory.lowEnergyMode = storedEnergy < this.room.memory.energyThreshold;
  }

  private checkSafeMode(): void {
    const controller = this.room.controller;
    if (!controller || !controller.my) {
      return;
    }
    if (controller.safeMode || controller.safeModeCooldown || controller.safeModeAvailable <= 0) {
      return;
    }

    const cache = RoomCache.get(this.room);
    if (cache.hostiles.length === 0) {
      return;
    }

    if (shouldActivateSafeMode(this.room, cache.hostiles, cache.myStructures, cache.myCreeps)) {
      const result = controller.activateSafeMode();
      if (result === OK) {
        console.log(`[DEFCON ${this.room.memory.defcon}] Activated Safe Mode in ${this.room.name}!`);
      }
    }
  }

  private runTowers(): void {
    const cache = RoomCache.get(this.room);
    const towers = cache.towers;
    if (towers.length === 0) {
      return;
    }

    const hostiles = cache.hostiles;
    const injuredCreeps = cache.myCreeps.filter(c => c.hits < c.hitsMax);
    const focusTarget = pickTowerFocusTarget(towers, hostiles);

    const hasBuilders = cache.myCreeps.some(c => c.memory.role === "builder");
    const wallCap = hasBuilders ? TOWER_WALL_EMERGENCY_CAP : WALL_REPAIR_CAP;
    const plannedWallKeys = getPlannedWallKeys(this.room);
    const rampartUpkeepTarget = getRampartUpkeepTarget(this.room, cache.structures);

    for (const tower of towers) {
      if (focusTarget) {
        tower.attack(focusTarget);
        continue;
      }

      if (injuredCreeps.length > 0) {
        const injuredCreep = tower.pos.findClosestByRange(injuredCreeps);
        if (injuredCreep) {
          tower.heal(injuredCreep);
          continue;
        }
      }

      // Priority 1: save critically low walls/ramparts (< 5k HP) whenever tower has >= 100 energy so ramparts never decay to 0
      if (tower.store[RESOURCE_ENERGY] >= 100) {
        const criticalWalls = cache.structures.filter(
          s =>
            isManagedWall(s, plannedWallKeys) &&
            s.hits !== undefined &&
            s.hitsMax !== undefined &&
            s.hits < Math.min(s.hitsMax, TOWER_WALL_EMERGENCY_CAP)
        );
        if (criticalWalls.length > 0) {
          criticalWalls.sort((a, b) => a.hits - b.hits);
          tower.repair(criticalWalls[0]);
          continue;
        }
      }

      if (tower.store[RESOURCE_ENERGY] > tower.store.getCapacity(RESOURCE_ENERGY) * 0.5) {
        // Priority 2: repair damaged non-wall structures (< 80% HP)
        const damagedNonWalls = cache.structures.filter(
          s => s.structureType !== STRUCTURE_WALL && s.structureType !== STRUCTURE_RAMPART && s.hits < s.hitsMax * 0.8
        );
        const damagedStructure = tower.pos.findClosestByRange(damagedNonWalls);
        if (damagedStructure) {
          tower.repair(damagedStructure);
          continue;
        }

        // Priority 3: when no builders are alive, maintain ramparts up to the room's wall floor
        // (and walls up to WALL_REPAIR_CAP); when Storage has a large surplus (>= 250k) and
        // tower is >= 70% full, assist fortifying all walls/ramparts up to getWallRepairTarget().
        const storageEnergy = this.room.storage ? this.room.storage.store[RESOURCE_ENERGY] : 0;
        const surplusTowerFortify =
          storageEnergy >= 250000 &&
          tower.store[RESOURCE_ENERGY] >= tower.store.getCapacity(RESOURCE_ENERGY) * 0.7;
        const effectiveWallCap = surplusTowerFortify ? getWallRepairTarget(this.room) : wallCap;
        const effectiveRampartCap = Math.max(effectiveWallCap, rampartUpkeepTarget);
        if (!hasBuilders || surplusTowerFortify) {
          const lowWalls = cache.structures.filter(s => {
            if (!isManagedWall(s, plannedWallKeys) || s.hits === undefined || s.hitsMax === undefined) {
              return false;
            }
            const cap = s.structureType === STRUCTURE_RAMPART ? effectiveRampartCap : effectiveWallCap;
            return s.hits < Math.min(s.hitsMax, cap);
          });
          if (lowWalls.length > 0) {
            lowWalls.sort((a, b) => a.hits - b.hits);
            tower.repair(lowWalls[0]);
          }
        }
      }
    }
  }

  private drawHud(): void {
    const visual = this.room.visual;
    const controller = this.room.controller;
    const rclText = controller
      ? `RCL ${controller.level} (${Math.floor((controller.progress / Math.max(1, controller.progressTotal)) * 100)}%)`
      : "Unclaimed";
    const energyText = `Energy: ${this.room.energyAvailable}/${this.room.energyCapacityAvailable}`;
    const counts: RoleTargets = this.spawnManager.getRoleCounts();
    const targets: RoleTargets = this.spawnManager.getRoleTargets();
    const defPart = counts.defender > 0 || targets.defender > 0 ? ` D:${counts.defender}/${targets.defender}` : "";
    const creepsText = `H:${counts.harvester}/${targets.harvester} Ha:${counts.hauler}/${targets.hauler} U:${counts.upgrader}/${targets.upgrader} B:${counts.builder}/${targets.builder}${defPart}`;

    const style: TextStyle = { align: "left", color: "#ffffff", font: 0.65, opacity: 0.85 };
    visual.text(`${this.room.name} | ${rclText}`, 1, 1, style);
    visual.text(energyText, 1, 1.8, style);
    visual.text(creepsText, 1, 2.6, style);

    if (this.room.memory.defcon > 0) {
      visual.text(`DEFCON ${this.room.memory.defcon}`, 1, 3.4, {
        align: "left",
        color: "#ff4444",
        font: 0.7,
        opacity: 0.95
      });
    }
  }
}
