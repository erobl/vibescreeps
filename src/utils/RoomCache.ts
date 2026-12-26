export interface RoomSnapshot {
  sources: Source[];
  activeSources: Source[];
  structures: AnyStructure[];
  myStructures: AnyOwnedStructure[];
  myCreeps: Creep[];
  spawns: StructureSpawn[];
  extensions: StructureExtension[];
  towers: StructureTower[];
  links: StructureLink[];
  containers: StructureContainer[];
  sourceContainers: StructureContainer[];
  constructionSites: ConstructionSite[];
  hostiles: Creep[];
  droppedEnergy: Resource[];
  tombstonesWithEnergy: Tombstone[];
  ruinsWithEnergy: Ruin[];
  spawnOrExtNeedingEnergy: (StructureSpawn | StructureExtension)[];
  towersNeedingEnergy: StructureTower[];
  energyStructures: (StructureContainer | StructureStorage)[];
  hasHaulers: boolean;
}

/**
 * Per-tick in-memory cache of expensive room.find() queries.
 * Automatically resets whenever Game.time advances, costing zero Memory serialization.
 */
export class RoomCache {
  private static cachedTick = -1;
  private static cache: Record<string, RoomSnapshot> = {};
  private static sourceIdCache = new Map<string, Id<Source>[]>();

  public static resetHeap(): void {
    this.cachedTick = -1;
    this.cache = {};
    this.sourceIdCache.clear();
  }

  private static getSources(room: Room): Source[] {
    if (typeof Game.getObjectById === "function") {
      const cachedIds = this.sourceIdCache.get(room.name);
      if (cachedIds) {
        const hydrated: Source[] = [];
        for (const id of cachedIds) {
          const obj = Game.getObjectById(id);
          if (obj) {
            hydrated.push(obj);
          }
        }
        if (hydrated.length === cachedIds.length) {
          return hydrated;
        }
      }

      const found = room.find(FIND_SOURCES);
      if (found.length > 0 && found.every(s => Boolean(s.id))) {
        this.sourceIdCache.set(
          room.name,
          found.map(s => s.id)
        );
      }
      return found;
    }

    return room.find(FIND_SOURCES);
  }

  public static get(room: Room): RoomSnapshot {
    if (this.cachedTick !== Game.time) {
      this.cachedTick = Game.time;
      this.cache = {};
    }

    const existing = this.cache[room.name];
    if (existing) {
      return existing;
    }

    const sources = this.getSources(room);
    const activeSources = sources.filter(s => s.energy > 0);
    const structures = room.find(FIND_STRUCTURES);
    const myCreeps = room.find(FIND_MY_CREEPS);
    const constructionSites = room.find(FIND_CONSTRUCTION_SITES);
    const hostiles = room.find(FIND_HOSTILE_CREEPS);

    const myStructures: AnyOwnedStructure[] = [];
    const spawns: StructureSpawn[] = [];
    const extensions: StructureExtension[] = [];
    const towers: StructureTower[] = [];
    const links: StructureLink[] = [];
    const containers: StructureContainer[] = [];
    const sourceContainers: StructureContainer[] = [];
    const spawnOrExtNeedingEnergy: (StructureSpawn | StructureExtension)[] = [];
    const towersNeedingEnergy: StructureTower[] = [];
    const energyStructures: (StructureContainer | StructureStorage)[] = [];

    for (const s of structures) {
      if ("my" in s && s.my) {
        myStructures.push(s);
        if (s.structureType === STRUCTURE_SPAWN) {
          spawns.push(s);
          if (s.store.getFreeCapacity(RESOURCE_ENERGY) > 0) {
            spawnOrExtNeedingEnergy.push(s);
          }
        } else if (s.structureType === STRUCTURE_EXTENSION) {
          extensions.push(s);
          if (s.store.getFreeCapacity(RESOURCE_ENERGY) > 0) {
            spawnOrExtNeedingEnergy.push(s);
          }
        } else if (s.structureType === STRUCTURE_TOWER) {
          towers.push(s);
          const towerThreshold = (room.memory?.defcon ?? 0) >= 1 ? 100 : 200;
          if (s.store.getFreeCapacity(RESOURCE_ENERGY) > towerThreshold) {
            towersNeedingEnergy.push(s);
          }
        } else if (s.structureType === STRUCTURE_LINK) {
          links.push(s);
        }
      }

      if (s.structureType === STRUCTURE_CONTAINER) {
        containers.push(s);
        if (sources.some(src => src.pos.inRangeTo(s.pos, 1))) {
          sourceContainers.push(s);
        }
        if (s.store[RESOURCE_ENERGY] >= 50) {
          energyStructures.push(s);
        }
      } else if (s.structureType === STRUCTURE_STORAGE && s.store[RESOURCE_ENERGY] >= 50) {
        energyStructures.push(s);
      }
    }

    const droppedEnergy = room.find(FIND_DROPPED_RESOURCES, {
      filter: r => r.resourceType === RESOURCE_ENERGY && r.amount >= 50
    });
    const tombstonesWithEnergy = room.find(FIND_TOMBSTONES, {
      filter: t => t.store[RESOURCE_ENERGY] >= 50
    });
    const ruinsWithEnergy =
      typeof FIND_RUINS !== "undefined"
        ? room.find(FIND_RUINS, {
            filter: r => r.store[RESOURCE_ENERGY] >= 50
          })
        : [];

    let hasHaulers = false;
    for (const name in Game.creeps) {
      const c = Game.creeps[name];
      if (c.memory && c.memory.role === "hauler" && c.memory.room === room.name) {
        hasHaulers = true;
        break;
      }
    }

    const snapshot: RoomSnapshot = {
      activeSources,
      constructionSites,
      containers,
      droppedEnergy,
      energyStructures,
      extensions,
      hasHaulers,
      hostiles,
      links,
      myCreeps,
      myStructures,
      ruinsWithEnergy,
      sourceContainers,
      sources,
      spawnOrExtNeedingEnergy,
      spawns,
      structures,
      tombstonesWithEnergy,
      towers,
      towersNeedingEnergy
    };

    this.cache[room.name] = snapshot;
    return snapshot;
  }
}
