import { RoleTargets, SpawnManager } from "managers/SpawnManager";
import { RoomPlanner } from "managers/RoomPlanner";

const WALL_REPAIR_CAP = 50000;

export class RoomManager {
  private room: Room;
  private spawnManager: SpawnManager;
  private roomPlanner: RoomPlanner;

  public constructor(room: Room) {
    this.room = room;
    this.spawnManager = new SpawnManager(room);
    this.roomPlanner = new RoomPlanner(room);
  }

  public run(): void {
    this.initMemory();
    this.updateRoomState();
    this.roomPlanner.run();
    this.runTowers();
    this.spawnManager.run();
    this.drawHud();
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
    const hostiles = this.room.find(FIND_HOSTILE_CREEPS);
    this.room.memory.defcon = hostiles.length > 0 ? 1 : 0;

    const storedEnergy = this.room.storage ? this.room.storage.store[RESOURCE_ENERGY] : this.room.energyAvailable;
    this.room.memory.energyLevel = storedEnergy;
    this.room.memory.lowEnergyMode = storedEnergy < this.room.memory.energyThreshold;
  }

  private runTowers(): void {
    const towers = this.room.find<StructureTower>(FIND_MY_STRUCTURES, {
      filter: (s): s is StructureTower => s.structureType === STRUCTURE_TOWER
    });
    if (towers.length === 0) {
      return;
    }

    const hostiles = this.room.find(FIND_HOSTILE_CREEPS);

    for (const tower of towers) {
      // 1. Attack closest hostile
      if (hostiles.length > 0) {
        const closestHostile = tower.pos.findClosestByRange(hostiles);
        if (closestHostile) {
          tower.attack(closestHostile);
          continue;
        }
      }

      // 2. Heal damaged friendly creeps
      const injuredCreep = tower.pos.findClosestByRange(FIND_MY_CREEPS, {
        filter: c => c.hits < c.hitsMax
      });
      if (injuredCreep) {
        tower.heal(injuredCreep);
        continue;
      }

      // 3. Repair decaying structures (only if tower has > 50% energy reserve for defense)
      if (tower.store[RESOURCE_ENERGY] > tower.store.getCapacity(RESOURCE_ENERGY) * 0.5) {
        const damagedStructure = tower.pos.findClosestByRange(FIND_STRUCTURES, {
          filter: s => {
            if (s.structureType === STRUCTURE_WALL || s.structureType === STRUCTURE_RAMPART) {
              return s.hits < Math.min(s.hitsMax, WALL_REPAIR_CAP);
            }
            return s.hits < s.hitsMax * 0.8;
          }
        });
        if (damagedStructure) {
          tower.repair(damagedStructure);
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
    const creepsText = `H:${counts.harvester}/${targets.harvester} Ha:${counts.hauler}/${targets.hauler} U:${counts.upgrader}/${targets.upgrader} B:${counts.builder}/${targets.builder}`;

    const style: TextStyle = { align: "left", color: "#ffffff", font: 0.65, opacity: 0.85 };
    visual.text(`${this.room.name} | ${rclText}`, 1, 1, style);
    visual.text(energyText, 1, 1.8, style);
    visual.text(creepsText, 1, 2.6, style);
  }
}
