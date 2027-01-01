import {
  RAMPART_CATCHUP_LAG,
  WALL_REPAIR_CAP,
  getMinManagedWallHits,
  getPlannedWallKeys,
  getWallRepairTarget,
  isManagedWall
} from "managers/RoomManager";
import { CreepRole } from "creeps/CreepJob";
import { LinkManager } from "managers/LinkManager";
import { RoomCache } from "utils/RoomCache";

export interface RoleTargets {
  harvester: number;
  hauler: number;
  upgrader: number;
  builder: number;
  defender: number;
  mineralHarvester: number;
}

export interface BodyBuildOptions {
  isStaticHarvester?: boolean;
  hasStorage?: boolean;
  hasCtrlContainer?: boolean;
  storageEnergy?: number;
  rcl?: number;
  rampartDefender?: boolean;
}

interface RemoteSpawnOrder {
  role: CreepRole;
  targetRoom?: string;
}

const MAX_REMOTE_ROOMS = 2;
const SCOUT_STALE_TICKS = 5000;

export class SpawnManager {
  private room: Room;

  public constructor(room: Room) {
    this.room = room;
  }

  public run(): void {
    const cache = RoomCache.get(this.room);
    const spawns = cache.spawns;
    if (spawns.length === 0) {
      return;
    }

    const idleSpawns: StructureSpawn[] = [];
    for (const spawn of spawns) {
      if (spawn.spawning) {
        const spawningCreep = Game.creeps[spawn.spawning.name];
        const roleLabel = spawningCreep ? spawningCreep.memory.role : "creep";
        this.room.visual.text(`🛠️ ${roleLabel}`, spawn.pos.x + 1, spawn.pos.y, {
          align: "left",
          opacity: 0.8
        });
      } else {
        idleSpawns.push(spawn);
      }
    }

    if (idleSpawns.length === 0) {
      return;
    }

    const counts = this.getRoleCounts(true);
    const targets = this.getRoleTargets();
    const controller = this.room.controller;
    const hasCtrlContainer =
      controller !== undefined && cache.containers.some(c => c.pos.inRangeTo(controller.pos, 3));

    for (const spawn of idleSpawns) {

      const nextHomeRole = this.pickNextRole(counts, targets);
      if (nextHomeRole) {
        const isEmergencyHarvester = counts.harvester === 0 && nextHomeRole === "harvester";
        const isEmergencyHauler = counts.hauler === 0 && targets.hauler > 0 && nextHomeRole === "hauler";
        const isEmergencyDefender = nextHomeRole === "defender" && this.room.energyAvailable >= 190;
        const isEmergency = isEmergencyHarvester || isEmergencyHauler || isEmergencyDefender;
        const budget = isEmergency ? this.room.energyAvailable : this.room.energyCapacityAvailable;

        const hasRamparts = cache.structures.some(s => s.structureType === STRUCTURE_RAMPART);
        const seriousHostiles = cache.hostiles.some(
          h => (h.owner && h.owner.username !== "Invader") || h.getActiveBodyparts(HEAL) > 0
        );
        const isStaticHarvester =
          nextHomeRole === "harvester" && !isEmergency && targets.hauler > 0 && counts.hauler > 0;
        const body = SpawnManager.buildBody(nextHomeRole, budget, {
          hasCtrlContainer,
          hasStorage: this.room.storage !== undefined,
          isStaticHarvester,
          rampartDefender: nextHomeRole === "defender" && hasRamparts && seriousHostiles,
          rcl: controller ? controller.level : 1,
          storageEnergy: this.room.storage ? this.room.storage.store[RESOURCE_ENERGY] : 0
        });
        const homeBodyCost = this.calculateBodyCost(body);
        if (body.length === 0 || this.room.energyAvailable < homeBodyCost) {
          break;
        }

        const name = `${nextHomeRole}_${this.room.name}_${Game.time}`;
        const needsSource =
          nextHomeRole === "harvester" || nextHomeRole === "builder" || nextHomeRole === "upgrader";
        const sourceId = needsSource ? this.pickLeastAssignedSource() : undefined;
        const result = spawn.spawnCreep(body, name, {
          memory: {
            role: nextHomeRole,
            room: this.room.name,
            sourceId,
            working: false
          }
        });

        if (result === OK) {
          counts[nextHomeRole] += 1;
        }
        continue;
      }

      // Home economy is fully staffed: handle active raid, then expansion claims, then remote mining
      const remoteOrder = this.pickNextRaidOrder() ?? this.pickNextExpansionOrder() ?? this.pickNextRemoteOrder();
      if (!remoteOrder) {
        break;
      }

      const remoteBudget = this.room.energyCapacityAvailable;
      const remoteBody = SpawnManager.buildBody(remoteOrder.role, remoteBudget);
      const bodyCost = this.calculateBodyCost(remoteBody);
      if (remoteBody.length === 0 || this.room.energyAvailable < bodyCost) {
        break;
      }

      const suffix = remoteOrder.targetRoom ? `_${remoteOrder.targetRoom}` : "";
      const remoteName = `${remoteOrder.role}${suffix}_${Game.time}`;
      spawn.spawnCreep(remoteBody, remoteName, {
        memory: {
          role: remoteOrder.role,
          room: this.room.name,
          targetRoom: remoteOrder.targetRoom,
          working: false
        }
      });
    }
  }

  public getRoleCounts(excludeDying = false): RoleTargets {
    const counts: RoleTargets = {
      builder: 0,
      defender: 0,
      harvester: 0,
      hauler: 0,
      mineralHarvester: 0,
      upgrader: 0
    };

    for (const name in Game.creeps) {
      const creep = Game.creeps[name];
      if (creep.memory.room !== this.room.name || !(creep.memory.role in counts)) {
        continue;
      }
      // Exclude remote-assigned defenders from home defender count
      if (creep.memory.role === "defender" && creep.memory.targetRoom) {
        continue;
      }
      if (
        excludeDying &&
        (creep.memory.role === "harvester" || creep.memory.role === "hauler") &&
        !creep.spawning &&
        creep.ticksToLive !== undefined &&
        creep.ticksToLive < 50
      ) {
        continue;
      }
      counts[creep.memory.role as keyof RoleTargets] += 1;
    }

    return counts;
  }

  public getRoleTargets(): RoleTargets {
    const cache = RoomCache.get(this.room);
    const sources = cache.sources;
    const sourceContainers = cache.sourceContainers;
    const hasConstructionSites = cache.constructionSites.length > 0;
    const rcl = this.room.controller ? this.room.controller.level : 1;

    const totalDroppedEnergy = cache.droppedEnergy.reduce((sum, r) => sum + r.amount, 0);
    const controller = this.room.controller;
    const ctrlContainer =
      controller !== undefined ? cache.containers.find(c => c.pos.inRangeTo(controller.pos, 3)) : undefined;
    const { controllerLink, sourceLinks, storageLink } =
      cache.links.length >= 2
        ? LinkManager.classifyLinks(cache.links, controller, this.room.storage, sources)
        : { controllerLink: undefined, sourceLinks: [], storageLink: undefined };
    const hasLinkNetwork = Boolean(controllerLink && storageLink);
    const ctrlContainerFull = hasLinkNetwork
      ? (controllerLink?.store[RESOURCE_ENERGY] ?? 0) >= 600
      : ctrlContainer !== undefined && ctrlContainer.store[RESOURCE_ENERGY] >= 1500;
    const storageEnergy = this.room.storage ? this.room.storage.store[RESOURCE_ENERGY] : 0;

    const hasSourceInfra = sourceContainers.length > 0 || sourceLinks.length > 0;
    const harvesterTarget =
      hasSourceInfra ? Math.max(sources.length, sourceContainers.length) : Math.max(3, sources.length);

    // At RCL 6+, sources with a Source Link beam energy directly; still keep >= 1 hauler whenever Storage or Links exist
    const unlinkedContainers = sourceContainers.filter(
      c => !sourceLinks.some(l => l.pos.inRangeTo(c.pos, 2))
    );
    const baseHaulers = hasSourceInfra || this.room.storage ? Math.max(1, unlinkedContainers.length) : 0;
    let haulerTarget = baseHaulers;
    if (haulerTarget > 0) {
      const fullUnlinked = unlinkedContainers.filter(c => c.store[RESOURCE_ENERGY] >= 1600).length;
      const ctrlStarved = hasLinkNetwork
        ? (controllerLink?.store[RESOURCE_ENERGY] ?? 0) < 200
        : ctrlContainer !== undefined && ctrlContainer.store[RESOURCE_ENERGY] < 500;
      if (totalDroppedEnergy > 3000 || (unlinkedContainers.length > 0 && fullUnlinked >= unlinkedContainers.length && totalDroppedEnergy > 1500)) {
        haulerTarget = baseHaulers + 2;
      } else if (
        totalDroppedEnergy > 800 ||
        (unlinkedContainers.length > 0 && fullUnlinked >= unlinkedContainers.length) ||
        (ctrlStarved && fullUnlinked > 0)
      ) {
        haulerTarget = baseHaulers + 1;
      }
    }

    const hasHeavyUpgraders =
      (ctrlContainer !== undefined || controllerLink !== undefined) && this.room.energyCapacityAvailable >= 750;

    // Hysteresis flip-flop (Schmitt trigger): latch ON at >= 400k Storage, latch OFF at <= 300k
    let energyOverflow = Boolean(this.room.memory?.energyOverflow);
    if (storageEnergy >= 400000) {
      energyOverflow = true;
    } else if (storageEnergy <= 300000) {
      energyOverflow = false;
    }
    if (this.room.memory) {
      this.room.memory.energyOverflow = energyOverflow;
    }

    let upgraderTarget = 2;
    if (rcl === 1 || rcl === 8) {
      upgraderTarget = 1;
    } else if (this.room.storage && storageEnergy < 20000 && totalDroppedEnergy <= 2000) {
      upgraderTarget = 1;
    } else if (rcl >= 5 && hasLinkNetwork && this.room.energyCapacityAvailable >= 1600) {
      // Scale with full-packet link throughput (4x 12W = 48 WORK while overflowing 400k -> 300k)
      upgraderTarget = energyOverflow ? 4 : storageEnergy > 200000 ? 3 : 2;
    } else if (rcl >= 2 && rcl <= 4 && storageEnergy > 500000) {
      // Huge inherited/overflowing Storage at early RCL: power-level straight to RCL 5
      upgraderTarget = 6;
    } else if (hasHeavyUpgraders) {
      upgraderTarget = totalDroppedEnergy > 4000 || storageEnergy > 200000 ? 4 : 3;
    } else if (totalDroppedEnergy > 2000 || storageEnergy > 150000) {
      upgraderTarget = 4;
    } else if (ctrlContainerFull || storageEnergy > 50000) {
      upgraderTarget = 3;
    }

    const needsPreTowerRepair =
      cache.towers.length === 0 &&
      cache.structures.some(
        s => s.structureType !== STRUCTURE_WALL && s.structureType !== STRUCTURE_RAMPART && s.hits < s.hitsMax * 0.65
      );
    const wallTarget = getWallRepairTarget(this.room);
    const plannedWallKeys = getPlannedWallKeys(this.room);
    const minManagedWallHits = getMinManagedWallHits(this.room, cache.structures);
    const wallsNeedFortify =
      storageEnergy >= 100000 &&
      cache.structures.some(
        s =>
          isManagedWall(s, plannedWallKeys) &&
          s.hits !== undefined &&
          s.hitsMax !== undefined &&
          s.hits < Math.min(s.hitsMax, wallTarget * 0.9)
      );
    const rampartsNeedCatchUp =
      storageEnergy >= 30000 &&
      minManagedWallHits > WALL_REPAIR_CAP &&
      cache.structures.some(
        s =>
          s.structureType === STRUCTURE_RAMPART &&
          s.hits !== undefined &&
          s.hitsMax !== undefined &&
          s.hits < Math.min(s.hitsMax, minManagedWallHits) - RAMPART_CATCHUP_LAG
      );
    const underSiegeWithWalls =
      (this.room.memory.defcon ?? 0) >= 1 &&
      cache.structures.some(
        s => (s.structureType === STRUCTURE_WALL || s.structureType === STRUCTURE_RAMPART) && s.hits !== undefined
      );

    let builderTarget = 0;
    if (hasConstructionSites) {
      builderTarget = !hasSourceInfra && !this.room.storage ? 4 : 2;
    } else if (underSiegeWithWalls) {
      builderTarget = 2;
    } else if (wallsNeedFortify) {
      builderTarget = energyOverflow ? 3 : storageEnergy >= 250000 ? 2 : 1;
    } else if (rampartsNeedCatchUp) {
      builderTarget = 1;
    } else if (needsPreTowerRepair) {
      builderTarget = 1;
    }

    // Spawn 1 MineralHarvester at RCL 6+ when an Extractor is built, mineral is available, and Storage/Terminal has room
    let mineralHarvesterTarget = 0;
    if (rcl >= 6 && this.room.storage && this.room.storage.store.getFreeCapacity() > 20000) {
      const hasExtractor = cache.myStructures.some(s => s.structureType === STRUCTURE_EXTRACTOR);
      if (hasExtractor) {
        const minerals = this.room.find(FIND_MINERALS);
        if (minerals.length > 0 && minerals[0].mineralAmount > 0) {
          mineralHarvesterTarget = 1;
        }
      }
    }

    // Spawn defenders when hostiles appear and either towers are offline OR it's a serious threat (player creep, healer, or >= 2 hostiles)
    const activeTowers = cache.towers.filter(s => s.store[RESOURCE_ENERGY] >= 10);
    const seriousHostiles = cache.hostiles.some(
      h =>
        (h.owner && h.owner.username !== "Invader") ||
        h.getActiveBodyparts(HEAL) > 0
    );
    const defenderTarget =
      cache.hostiles.length > 0 && (activeTowers.length === 0 || seriousHostiles || cache.hostiles.length >= 2)
        ? Math.min(2, Math.max(1, cache.hostiles.length))
        : 0;

    return {
      builder: builderTarget,
      defender: defenderTarget,
      harvester: harvesterTarget,
      hauler: haulerTarget,
      mineralHarvester: mineralHarvesterTarget,
      upgrader: upgraderTarget
    };
  }

  private pickNextRole(counts: RoleTargets, targets: RoleTargets): keyof RoleTargets | null {
    // Always recover from 0 harvesters or 0 haulers first so energy flow can never deadlock
    if (counts.harvester === 0 && targets.harvester > 0) {
      return "harvester";
    }
    if (counts.hauler === 0 && targets.hauler > 0) {
      return "hauler";
    }
    const priority: (keyof RoleTargets)[] = [
      "defender",
      "harvester",
      "hauler",
      "upgrader",
      "builder",
      "mineralHarvester"
    ];
    for (const role of priority) {
      if (counts[role] < targets[role]) {
        return role;
      }
    }
    return null;
  }

  private pickNextRaidOrder(): RemoteSpawnOrder | null {
    const raidRoom = Memory.raidRoom;
    const rcl = this.room.controller ? this.room.controller.level : 0;
    if (!raidRoom || rcl < 3 || this.room.memory.defcon > 0) {
      return null;
    }

    const myDist = Game.map.getRoomLinearDistance(this.room.name, raidRoom);
    if (myDist > 4) {
      return null;
    }

    const closerEligible = Object.values(Game.rooms).some(
      r =>
        r.name !== this.room.name &&
        r.controller &&
        r.controller.my &&
        r.controller.level >= 3 &&
        (r.memory.defcon ?? 0) === 0 &&
        Game.map.getRoomLinearDistance(r.name, raidRoom) < myDist
    );
    if (closerEligible) {
      return null;
    }

    // Check empire-wide if an active raider is already assigned to this room
    const activeRaiders = Object.values(Game.creeps).filter(
      c =>
        c.memory.role === "defender" &&
        c.memory.targetRoom === raidRoom &&
        (c.spawning || c.ticksToLive === undefined || c.ticksToLive >= 100)
    ).length;

    if (activeRaiders < 1) {
      return { role: "defender", targetRoom: raidRoom };
    }

    return null;
  }

  private pickNextExpansionOrder(): RemoteSpawnOrder | null {
    const rcl = this.room.controller ? this.room.controller.level : 0;
    if (rcl < 4 || !this.room.storage || this.room.memory.defcon > 0) {
      return null;
    }

    const queue = Memory.roomqueue;
    if (!Array.isArray(queue) || queue.length === 0) {
      return null;
    }

    const ownedCount = Object.values(Game.rooms).filter(r => r.controller && r.controller.my).length;

    for (let i = 0; i < queue.length; i++) {
      const targetName = queue[i];
      const myDist = targetName ? Game.map.getRoomLinearDistance(this.room.name, targetName) : 99;
      if (!targetName || myDist > 6) {
        continue;
      }

      // Let the closest eligible owned colony (RCL 4+, Storage, active Spawn, DEFCON 0) handle this expansion/rebuild
      const closerEligibleExists = Object.values(Game.rooms).some(
        r =>
          r.name !== this.room.name &&
          r.name !== targetName &&
          r.controller &&
          r.controller.my &&
          r.controller.level >= 4 &&
          r.storage !== undefined &&
          r.find(FIND_MY_SPAWNS).length > 0 &&
          (r.memory.defcon ?? 0) === 0 &&
          Game.map.getRoomLinearDistance(r.name, targetName) < myDist
      );
      if (closerEligibleExists) {
        continue;
      }

      const targetRoom = Game.rooms[targetName];
      const isOwned = Boolean(targetRoom && targetRoom.controller && targetRoom.controller.my);

      if (targetRoom && targetRoom.find(FIND_HOSTILE_CREEPS).length > 0) {
        continue;
      }

      if (!isOwned) {
        if (ownedCount >= Game.gcl.level) {
          continue;
        }
        if (this.countRemoteCreeps("claimer", targetName) === 0) {
          return { role: "claimer", targetRoom: targetName };
        }
        return null;
      }

      // Room is owned: check if expansion bootstrap is complete (has Spawn and RCL >= 2)
      const hasSpawn = targetRoom.find(FIND_MY_SPAWNS).length > 0;
      const targetRcl = targetRoom.controller ? targetRoom.controller.level : 1;
      if (hasSpawn && targetRcl >= 2) {
        queue.splice(i, 1);
        i -= 1;
        continue;
      }

      // Send up to 2 Pioneers to build Spawn and bootstrap to RCL 2
      if (this.countRemoteCreeps("pioneer", targetName, true) < 2) {
        return { role: "pioneer", targetRoom: targetName };
      }
      return null;
    }

    return null;
  }

  private pickNextRemoteOrder(): RemoteSpawnOrder | null {
    const rcl = this.room.controller ? this.room.controller.level : 0;
    // Gate remote mining until RCL 4 + Storage are built, home room is safe, and storage isn't nearly full
    if (rcl < 4 || !this.room.storage || this.room.memory.defcon > 0) {
      return null;
    }
    if (this.room.storage.store[RESOURCE_ENERGY] > 750000) {
      return null;
    }

    const intelMap = this.room.memory.remoteRooms ?? {};

    // 1. Check if we need a scout for unscouted/stale valid exits
    const exits = Game.map.describeExits(this.room.name);
    if (exits) {
      const homeStatus = Game.map.getRoomStatus(this.room.name).status;
      const needsScout = Object.values(exits).some(adj => {
        if (!adj || Game.map.getRoomStatus(adj).status !== homeStatus) {
          return false;
        }
        const intel = intelMap[adj];
        return !intel || Game.time - intel.lastScouted > SCOUT_STALE_TICKS;
      });

      if (needsScout && this.countRemoteCreeps("scout") === 0) {
        return { role: "scout" };
      }
    }

    // 2. Pick up to MAX_REMOTE_ROOMS enabled adjacent rooms, preferring highest effective (assigned) source count
    const effectiveSources = (intel: RemoteRoomIntel): number =>
      intel.sourceIds ? intel.sourceIds.length : intel.sources;
    const enabledRooms = Object.entries(intelMap)
      .filter(([remoteName, intel]) => intel.enabled && effectiveSources(intel) > 0 && !this.isRemoteClaimedByOtherRoom(remoteName))
      .sort((a, b) => effectiveSources(b[1]) - effectiveSources(a[1]))
      .slice(0, MAX_REMOTE_ROOMS);

    for (const [remoteName, intel] of enabledRooms) {
      // Clear invaders in remote rooms before sending workers
      if (intel.hasHostiles) {
        if (this.countRemoteCreeps("defender", remoteName) === 0) {
          return { role: "defender", targetRoom: remoteName };
        }
        continue;
      }

      const desiredSources = intel.sourceIds ? intel.sourceIds.length : intel.sources;
      if (this.countRemoteCreeps("remoteHarvester", remoteName, true) < desiredSources) {
        return { role: "remoteHarvester", targetRoom: remoteName };
      }

      const desiredHaulers = Math.max(2, desiredSources * 2);
      if (this.countRemoteCreeps("remoteHauler", remoteName, true) < desiredHaulers) {
        return { role: "remoteHauler", targetRoom: remoteName };
      }

      const liveRemote = Game.rooms[remoteName];
      const liveReservation = liveRemote?.controller?.reservation?.ticksToEnd;
      const reservationTicks = liveReservation !== undefined ? liveReservation : intel.reservationTicks;

      // Dynamically pre-spawn replacement reserver before the current one dies (spawn time + travel time)
      const roomDist = Math.max(1, Game.map.getRoomLinearDistance(this.room.name, remoteName));
      const reserverLeadTime = 18 + roomDist * 55;
      const activeReserverExists = Object.values(Game.creeps).some(
        c =>
          c.memory.role === "reserver" &&
          c.memory.targetRoom === remoteName &&
          (c.spawning || c.ticksToLive === undefined || c.ticksToLive > reserverLeadTime)
      );
      if (reservationTicks < 3500 && !activeReserverExists) {
        return { role: "reserver", targetRoom: remoteName };
      }
    }

    return null;
  }

  private isRemoteClaimedByOtherRoom(remoteName: string): boolean {
    const targetRoom = Game.rooms[remoteName];
    if (targetRoom && targetRoom.controller && targetRoom.controller.my) {
      return true;
    }

    const mySourceIds = this.room.memory.remoteRooms?.[remoteName]?.sourceIds;
    const myRcl = this.room.controller ? this.room.controller.level : 0;
    for (const otherName in Game.rooms) {
      if (otherName === this.room.name) {
        continue;
      }
      const other = Game.rooms[otherName];
      if (!other.controller || !other.controller.my || !other.storage) {
        continue;
      }
      const otherIntel = other.memory.remoteRooms?.[remoteName];
      if (!otherIntel || !otherIntel.enabled) {
        continue;
      }

      // Allow two colonies to share a remote room cleanly when they have disjoint assigned sourceIds
      if (mySourceIds && otherIntel.sourceIds) {
        const overlaps = mySourceIds.some(id => otherIntel.sourceIds?.includes(id));
        if (!overlaps) {
          continue;
        }
      }

      // If the other colony already has active remote workers in this room, yield it cleanly
      const otherHasActiveRemote = Object.values(Game.creeps).some(
        c =>
          c.memory.room === otherName &&
          c.memory.targetRoom === remoteName &&
          (c.memory.role === "remoteHarvester" || c.memory.role === "remoteHauler")
      );
      if (otherHasActiveRemote) {
        return true;
      }

      const otherRcl = other.controller.level;
      if (otherRcl > myRcl || (otherRcl === myRcl && otherName < this.room.name)) {
        return true;
      }
    }

    return false;
  }

  private countRemoteCreeps(role: CreepRole, targetRoom?: string, excludeDying = false): number {
    let count = 0;
    for (const name in Game.creeps) {
      const creep = Game.creeps[name];
      if (creep.memory.room !== this.room.name || creep.memory.role !== role) {
        continue;
      }
      if (targetRoom && creep.memory.targetRoom !== targetRoom) {
        continue;
      }
      if (excludeDying && !creep.spawning && creep.ticksToLive !== undefined && creep.ticksToLive < 80) {
        continue;
      }
      count += 1;
    }
    return count;
  }

  private calculateBodyCost(body: BodyPartConstant[]): number {
    return body.reduce((sum, part) => sum + BODYPART_COST[part], 0);
  }

  private pickLeastAssignedSource(): Id<Source> | undefined {
    const sources = this.room.find(FIND_SOURCES);
    if (sources.length === 0) {
      return undefined;
    }

    const sourceCounts = new Map<Id<Source>, number>();
    for (const source of sources) {
      sourceCounts.set(source.id, 0);
    }

    for (const name in Game.creeps) {
      const creep = Game.creeps[name];
      if (
        creep.memory.room === this.room.name &&
        creep.memory.sourceId &&
        (creep.ticksToLive === undefined || creep.ticksToLive >= 50)
      ) {
        const current = sourceCounts.get(creep.memory.sourceId);
        if (current !== undefined) {
          sourceCounts.set(creep.memory.sourceId, current + 1);
        }
      }
    }

    let bestSource = sources[0].id;
    let bestCount = Number.MAX_SAFE_INTEGER;
    for (const [id, count] of sourceCounts.entries()) {
      if (count < bestCount) {
        bestCount = count;
        bestSource = id;
      }
    }
    return bestSource;
  }

  public static buildBody(
    role: CreepRole,
    energyBudget: number,
    options: boolean | BodyBuildOptions = false
  ): BodyPartConstant[] {
    const opts: BodyBuildOptions = typeof options === "boolean" ? { isStaticHarvester: options } : options;
    const isStaticHarvester = opts.isStaticHarvester ?? false;
    const hasStorage = opts.hasStorage ?? false;
    const hasCtrlContainer = opts.hasCtrlContainer ?? false;
    const storageEnergy = opts.storageEnergy ?? 0;
    const rcl = opts.rcl ?? 1;
    const rampartDefender = opts.rampartDefender ?? false;

    if (role === "scout") {
      return energyBudget >= 50 ? [MOVE] : [];
    }

    if (role === "claimer") {
      if (energyBudget >= 750) {
        return [CLAIM, MOVE, MOVE, MOVE];
      }
      if (energyBudget >= 650) {
        return [CLAIM, MOVE];
      }
      return [];
    }

    if (role === "pioneer") {
      if (energyBudget < 400) {
        return [];
      }
      const pBody: BodyPartConstant[] = [];
      let pRem = energyBudget;
      while (pRem >= 200 && pBody.length + 3 <= 18) {
        pBody.push(WORK, CARRY, MOVE);
        pRem -= 200;
      }
      return pBody;
    }

    if (role === "reserver") {
      if (energyBudget >= 1300) {
        return [CLAIM, CLAIM, MOVE, MOVE];
      }
      if (energyBudget >= 650) {
        return [CLAIM, MOVE];
      }
      return [];
    }

    if (role === "remoteHarvester") {
      if (energyBudget < 300) {
        return [];
      }
      // 5 WORK, 1 CARRY (to build/repair container), 3 MOVE = 700 energy
      const rBody: BodyPartConstant[] = [WORK, WORK, CARRY, MOVE];
      let rRem = energyBudget - 300;
      let workParts = 2;
      let moveParts = 1;
      while (rRem >= 100 && workParts < 5) {
        rBody.push(WORK);
        rRem -= 100;
        workParts += 1;
      }
      while (rRem >= 50 && moveParts < 3) {
        rBody.push(MOVE);
        rRem -= 50;
        moveParts += 1;
      }
      return rBody;
    }

    if (role === "defender") {
      if (energyBudget < 190) {
        return [];
      }

      // High-DPS 2:1 ATTACK:MOVE Rampart Defender (480 DPS at RCL 5-6, 660 DPS at RCL 7+) for base ramparts
      if (rampartDefender && energyBudget >= 550) {
        const maxTriplets = rcl >= 7 ? 11 : 8;
        const rDefBody: BodyPartConstant[] = [];
        let rem = energyBudget;
        let triplets = 0;
        while (rem >= 210 && triplets < maxTriplets && rDefBody.length + 3 <= 36) {
          rDefBody.push(ATTACK, ATTACK, MOVE);
          rem -= 210;
          triplets += 1;
        }
        return rDefBody;
      }

      const defBody: BodyPartConstant[] = [];
      let defRemaining = energyBudget;

      if (defRemaining >= 320) {
        defBody.push(TOUGH, MOVE);
        defRemaining -= 60;
      }
      if (defRemaining >= 520) {
        defBody.push(TOUGH, MOVE);
        defRemaining -= 60;
      }

      while (defRemaining >= 130 && defBody.length + 2 <= 20) {
        defBody.push(ATTACK, MOVE);
        defRemaining -= 130;
      }

      if (defBody.length === 2 && defRemaining >= 60) {
        defBody.unshift(TOUGH, MOVE);
      }

      return defBody;
    }

    if (energyBudget < 200) {
      return [];
    }

    const body: BodyPartConstant[] = [];
    let remaining = energyBudget;

    if (role === "harvester" && isStaticHarvester) {
      if (remaining < 250) {
        return [WORK, CARRY, MOVE];
      }
      body.push(WORK, WORK, MOVE);
      remaining -= 250;
      let workParts = 2;
      while (remaining >= 100 && workParts < 5) {
        body.push(WORK);
        remaining -= 100;
        workParts += 1;
      }
      if (remaining >= 50) {
        body.push(MOVE);
        remaining -= 50;
      }
      if (rcl >= 6 && remaining >= 50) {
        body.push(CARRY);
      }
      return body;
    }

    if (role === "hauler" || role === "remoteHauler") {
      const haulerMaxParts = role === "remoteHauler" || rcl >= 5 ? 32 : 16;
      while (remaining >= 100 && body.length + 2 <= haulerMaxParts) {
        body.push(CARRY, MOVE);
        remaining -= 100;
      }
      return body;
    }

    if (role === "mineralHarvester") {
      if (remaining < 350) {
        return [];
      }
      // 2 CARRY + 1 MOVE base (150e), then scale [WORK, WORK, MOVE] (250e) up to 12 WORK / 2 CARRY / 6 MOVE (1600e)
      body.push(CARRY, CARRY, MOVE);
      remaining -= 150;
      let mWork = 0;
      while (remaining >= 250 && mWork + 2 <= 12 && body.length + 3 <= 30) {
        body.push(WORK, WORK, MOVE);
        remaining -= 250;
        mWork += 2;
      }
      if (mWork === 0 && remaining >= 100) {
        body.push(WORK);
      }
      return body;
    }

    // WORK-heavy stationary upgraders (parked next to controller container/link)
    const lowStorage = hasStorage && storageEnergy < 20000;
    if (role === "upgrader" && !lowStorage && hasCtrlContainer && remaining >= 500 && remaining < 600) {
      return remaining >= 550
        ? [WORK, WORK, WORK, WORK, CARRY, MOVE, MOVE]
        : [WORK, WORK, WORK, WORK, CARRY, MOVE];
    }
    if (role === "upgrader" && !lowStorage && (storageEnergy >= 50000 || hasCtrlContainer) && remaining >= 600) {
      const maxWork =
        rcl === 8
          ? 15
          : storageEnergy > 200000
            ? 15
            : storageEnergy > 100000 || (rcl >= 5 && storageEnergy >= 50000)
              ? 12
              : storageEnergy >= 50000
                ? 8
                : 6;
      body.push(CARRY, CARRY, MOVE, MOVE);
      remaining -= 200;
      let workCount = 0;

      if (storageEnergy < 50000) {
        // Stationary RCL 2-3 controller-container upgrader (e.g. 6 WORK, 2 CARRY, 2 MOVE = 800e)
        while (remaining >= 100 && workCount < maxWork && body.length + 1 <= 40) {
          body.push(WORK);
          remaining -= 100;
          workCount += 1;
        }
        if (remaining >= 50 && body.length + 1 <= 40) {
          body.push(MOVE);
        }
        return body;
      }

      while (remaining >= 150 && workCount < maxWork && body.length + 2 <= 40) {
        body.push(WORK, MOVE);
        remaining -= 150;
        workCount += 1;
        if (workCount < maxWork && remaining >= 100 && body.length + 1 <= 40) {
          body.push(WORK);
          remaining -= 100;
          workCount += 1;
        }
      }
      return body;
    }

    // Dynamic worker part cap based on storage state
    let maxParts = 15;
    if (role === "upgrader" && hasStorage && storageEnergy < 20000) {
      maxParts = 6;
    } else if (role === "builder" && storageEnergy >= 50000) {
      maxParts = 24;
    }

    // General worker (mobile harvester, upgrader, builder): repeat [WORK, CARRY, MOVE] (200 energy each)
    while (remaining >= 200 && body.length + 3 <= maxParts) {
      body.push(WORK, CARRY, MOVE);
      remaining -= 200;
    }

    // Spend leftover 100 energy on an extra WORK part (2x harvest/build/upgrade speed) and 50 on MOVE
    if (remaining >= 100 && body.length + 1 <= maxParts) {
      body.push(WORK);
      remaining -= 100;
    }
    if (remaining >= 50 && body.length + 1 <= maxParts) {
      body.push(MOVE);
    }

    return body;
  }
}
