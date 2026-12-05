import { CreepRole } from "creeps/CreepJob";

export interface RoleTargets {
  harvester: number;
  hauler: number;
  upgrader: number;
  builder: number;
  defender: number;
}

export class SpawnManager {
  private room: Room;

  public constructor(room: Room) {
    this.room = room;
  }

  public run(): void {
    const spawns = this.room.find(FIND_MY_SPAWNS);
    if (spawns.length === 0) {
      return;
    }

    const counts = this.getRoleCounts(true);
    const targets = this.getRoleTargets();

    for (const spawn of spawns) {
      if (spawn.spawning) {
        const spawningCreep = Game.creeps[spawn.spawning.name];
        const roleLabel = spawningCreep ? spawningCreep.memory.role : "creep";
        this.room.visual.text(`🛠️ ${roleLabel}`, spawn.pos.x + 1, spawn.pos.y, {
          align: "left",
          opacity: 0.8
        });
        continue;
      }

      const nextRole = this.pickNextRole(counts, targets);
      if (!nextRole) {
        break;
      }

      const isEmergencyHarvester = counts.harvester === 0 && nextRole === "harvester";
      const isEmergencyDefender = nextRole === "defender" && this.room.energyAvailable >= 190;
      const isEmergency = isEmergencyHarvester || isEmergencyDefender;
      const budget = isEmergency ? this.room.energyAvailable : this.room.energyCapacityAvailable;

      if (this.room.energyAvailable < budget && !isEmergency) {
        // Wait for extensions/spawn to fill up before spawning a full-sized creep
        break;
      }

      const isStaticHarvester = nextRole === "harvester" && !isEmergency && targets.hauler > 0 && counts.hauler > 0;
      const body = SpawnManager.buildBody(nextRole, budget, isStaticHarvester);
      if (body.length === 0) {
        break;
      }

      const name = `${nextRole}_${this.room.name}_${Game.time}`;
      const sourceId = nextRole === "harvester" ? this.pickLeastAssignedSource() : undefined;
      const result = spawn.spawnCreep(body, name, {
        memory: {
          role: nextRole,
          room: this.room.name,
          sourceId,
          working: false
        }
      });

      if (result === OK) {
        counts[nextRole] += 1;
      }
    }
  }

  public getRoleCounts(excludeDying = false): RoleTargets {
    const counts: RoleTargets = {
      builder: 0,
      defender: 0,
      harvester: 0,
      hauler: 0,
      upgrader: 0
    };

    for (const name in Game.creeps) {
      const creep = Game.creeps[name];
      if (creep.memory.room !== this.room.name || !(creep.memory.role in counts)) {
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
      counts[creep.memory.role] += 1;
    }

    return counts;
  }

  public getRoleTargets(): RoleTargets {
    const sources = this.room.find(FIND_SOURCES);
    const sourceContainers = this.room.find(FIND_STRUCTURES, {
      filter: s => s.structureType === STRUCTURE_CONTAINER && s.pos.findInRange(FIND_SOURCES, 1).length > 0
    });
    const hasConstructionSites = this.room.find(FIND_CONSTRUCTION_SITES).length > 0;
    const rcl = this.room.controller ? this.room.controller.level : 1;

    const harvesterTarget =
      sourceContainers.length > 0 ? Math.max(sources.length, sourceContainers.length) : Math.max(2, sources.length);
    const haulerTarget = sourceContainers.length > 0 ? Math.max(1, sourceContainers.length) : 0;

    let upgraderTarget = 2;
    if (rcl === 1) {
      upgraderTarget = 1;
    } else if (this.room.storage && this.room.storage.store[RESOURCE_ENERGY] > 50000) {
      upgraderTarget = 3;
    }

    const builderTarget = hasConstructionSites ? 2 : 0;

    // Spawn defenders when hostiles are present and no active tower with energy can handle them
    const hostiles = this.room.find(FIND_HOSTILE_CREEPS);
    const activeTowers = this.room.find<StructureTower>(FIND_MY_STRUCTURES, {
      filter: (s): s is StructureTower => s.structureType === STRUCTURE_TOWER && s.store[RESOURCE_ENERGY] >= 10
    });
    const defenderTarget = hostiles.length > 0 && activeTowers.length === 0 ? Math.min(2, hostiles.length) : 0;

    return {
      builder: builderTarget,
      defender: defenderTarget,
      harvester: harvesterTarget,
      hauler: haulerTarget,
      upgrader: upgraderTarget
    };
  }

  private pickNextRole(counts: RoleTargets, targets: RoleTargets): CreepRole | null {
    // Always recover from 0 harvesters first, then prioritize defense before normal economy
    if (counts.harvester === 0 && targets.harvester > 0) {
      return "harvester";
    }
    const priority: CreepRole[] = ["defender", "harvester", "hauler", "upgrader", "builder"];
    for (const role of priority) {
      if (counts[role] < targets[role]) {
        return role;
      }
    }
    return null;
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
        creep.memory.role === "harvester" &&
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

  public static buildBody(role: CreepRole, energyBudget: number, isStaticHarvester = false): BodyPartConstant[] {
    if (role === "defender") {
      if (energyBudget < 190) {
        return [];
      }
      const defBody: BodyPartConstant[] = [];
      let defRemaining = energyBudget;

      // Add up to 2 TOUGH+MOVE pairs upfront when budget allows (60 energy each)
      if (defRemaining >= 320) {
        defBody.push(TOUGH, MOVE);
        defRemaining -= 60;
      }
      if (defRemaining >= 520) {
        defBody.push(TOUGH, MOVE);
        defRemaining -= 60;
      }

      // Fill remaining budget with ATTACK+MOVE pairs (130 energy each), capped at 20 parts
      while (defRemaining >= 130 && defBody.length + 2 <= 20) {
        defBody.push(ATTACK, MOVE);
        defRemaining -= 130;
      }

      // If budget was 190-259, add a TOUGH+MOVE to pair with the single ATTACK+MOVE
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
      // Static miner: up to 5 WORK (drains a 3000-energy source in 300 ticks) + 1-2 MOVE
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
      }
      return body;
    }

    if (role === "hauler") {
      // Pure logistics: pairs of [CARRY, MOVE] (100 energy each), capped at 16 parts (8 CARRY, 8 MOVE)
      while (remaining >= 100 && body.length + 2 <= 16) {
        body.push(CARRY, MOVE);
        remaining -= 100;
      }
      return body;
    }

    // General worker (mobile harvester, upgrader, builder): repeat [WORK, CARRY, MOVE] (200 energy each), capped at 15 parts
    while (remaining >= 200 && body.length + 3 <= 15) {
      body.push(WORK, CARRY, MOVE);
      remaining -= 200;
    }

    // Use leftover 100 energy for an extra CARRY + MOVE if available
    if (remaining >= 100 && body.length + 2 <= 15) {
      body.push(CARRY, MOVE);
    }

    return body;
  }
}
