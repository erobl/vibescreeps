import { CreepJob } from "creeps/CreepJob";

export class Defender extends CreepJob {
  public run(): void {
    const targetRoom = this.creep.memory.targetRoom;
    const isRaid = Boolean(targetRoom && Memory.raidRoom === targetRoom);

    // If our home room is currently under attack, defend it instead of leaving for a remote room
    if (
      targetRoom &&
      !isRaid &&
      this.creep.room.name === this.creep.memory.room &&
      this.creep.room.find(FIND_HOSTILE_CREEPS).length > 0
    ) {
      delete this.creep.memory.targetRoom;
    } else if (targetRoom && this.creep.room.name !== targetRoom) {
      this.moveToTarget(new RoomPosition(25, 25, targetRoom), "#ff0000", 20);
      return;
    }

    // Only interrupt combat to stomp an enemy spawn site if it has meaningful progress (>= 3000)
    if (isRaid) {
      const urgentSpawnSite = this.creep.room.find(FIND_HOSTILE_CONSTRUCTION_SITES, {
        filter: s => s.structureType === STRUCTURE_SPAWN && s.progress >= 3000
      })[0];
      if (urgentSpawnSite) {
        const adjHostile = this.creep.pos.findInRange(FIND_HOSTILE_CREEPS, 1)[0];
        if (adjHostile) {
          this.creep.attack(adjHostile);
        }
        this.moveToTarget(urgentSpawnSite.pos, "#ff0000", 0, 1);
        return;
      }
    }

    const target = this.findPriorityHostile();
    if (target) {
      this.engageTarget(target);
      return;
    }

    if (isRaid) {
      // Stomp any remaining hostile construction sites
      const anySite = this.creep.room.find(FIND_HOSTILE_CONSTRUCTION_SITES)[0];
      if (anySite) {
        this.moveToTarget(anySite.pos, "#ff0000", 0, 1);
        return;
      }

      // Destroy hostile spawns, towers, or other structures
      const hostileStruct = this.creep.pos.findClosestByRange(FIND_HOSTILE_STRUCTURES, {
        filter: s => s.structureType !== STRUCTURE_CONTROLLER
      });
      if (hostileStruct) {
        if (this.creep.attack(hostileStruct) === ERR_NOT_IN_RANGE) {
          this.moveToTarget(hostileStruct, "#ff0000", 1, 1);
        }
        return;
      }

      // Camp the raided room near its center so we immediately stomp any new spawn site or pioneers
      const campPos = new RoomPosition(25, 25, targetRoom as string);
      if (!this.creep.pos.inRangeTo(campPos, 6)) {
        this.moveToTarget(campPos, "#ff3333", 5, 1);
      }
      return;
    }

    // If we cleared a remote room, mark it safe and head home
    if (targetRoom && this.creep.room.name === targetRoom) {
      const homeRoom = Game.rooms[this.creep.memory.room];
      const intel = homeRoom?.memory.remoteRooms?.[targetRoom];
      if (intel) {
        intel.hasHostiles = false;
      }
      delete this.creep.memory.targetRoom;
      this.moveToTarget(new RoomPosition(25, 25, this.creep.memory.room), "#ff3333", 20);
      return;
    }

    // No hostiles: rally near the primary spawn without blocking it
    const spawns = this.creep.room.find(FIND_MY_SPAWNS);
    if (spawns.length > 0 && !this.creep.pos.inRangeTo(spawns[0].pos, 4)) {
      this.moveToTarget(spawns[0], "#ff3333", 3);
    }
  }

  private findPriorityHostile(): Creep | null {
    const hostiles = this.creep.room.find(FIND_HOSTILE_CREEPS);
    if (hostiles.length === 0) {
      return null;
    }

    // Prioritize healers and armed creeps, then closest by range
    hostiles.sort((a, b) => {
      const scoreA = this.threatScore(a);
      const scoreB = this.threatScore(b);
      if (scoreA !== scoreB) {
        return scoreB - scoreA;
      }
      return this.creep.pos.getRangeTo(a) - this.creep.pos.getRangeTo(b);
    });

    return hostiles[0];
  }

  private threatScore(hostile: Creep): number {
    let score = 0;
    if (hostile.getActiveBodyparts(HEAL) > 0) {
      score += 3;
    }
    if (hostile.getActiveBodyparts(RANGED_ATTACK) > 0) {
      score += 2;
    }
    if (hostile.getActiveBodyparts(ATTACK) > 0) {
      score += 2;
    }
    if (hostile.getActiveBodyparts(WORK) > 0) {
      score += 1;
    }
    return score;
  }

  private engageTarget(target: Creep): void {
    const hasAttack = this.creep.getActiveBodyparts(ATTACK) > 0;
    const hasRanged = this.creep.getActiveBodyparts(RANGED_ATTACK) > 0;
    const range = this.creep.pos.getRangeTo(target);

    if (hasRanged) {
      if (range <= 1) {
        this.creep.rangedMassAttack();
      } else if (range <= 3) {
        this.creep.rangedAttack(target);
      }
    }

    // Home-room rampart defense: against player hostiles, ALWAYS stay safely inside our ramparts
    // (move to the rampart closest to the hostile and shred them if they approach). Against NPC invaders,
    // only hug a rampart if we can hit them from it.
    if (!this.creep.memory.targetRoom && this.creep.room.controller && this.creep.room.controller.my) {
      const isPlayerHostile = Boolean(target.owner && target.owner.username !== "Invader");
      const attackRange = hasRanged ? 3 : 1;
      const allRamparts = this.creep.room.find<StructureRampart>(FIND_MY_STRUCTURES, {
        filter: (s): s is StructureRampart => s.structureType === STRUCTURE_RAMPART
      });
      const inRangeRamparts = allRamparts.filter(s => target.pos.inRangeTo(s.pos, attackRange));
      if (inRangeRamparts.length > 0) {
        const bestRampart = this.creep.pos.findClosestByRange(inRangeRamparts);
        if (bestRampart) {
          if (hasAttack && range <= 1) {
            this.creep.attack(target);
          }
          if (!this.creep.pos.isEqualTo(bestRampart.pos)) {
            this.creep.moveTo(bestRampart.pos, { maxRooms: 1, reusePath: 2, visualizePathStyle: { stroke: "#ff0000" } });
          }
          return;
        }
      } else if (isPlayerHostile && allRamparts.length > 0) {
        const interceptRampart = target.pos.findClosestByRange(allRamparts);
        if (interceptRampart) {
          if (hasAttack && range <= 1) {
            this.creep.attack(target);
          }
          if (!this.creep.pos.isEqualTo(interceptRampart.pos)) {
            this.creep.moveTo(interceptRampart.pos, {
              maxRooms: 1,
              reusePath: 2,
              visualizePathStyle: { stroke: "#ff0000" }
            });
          }
          return;
        }
      }
    }

    if (hasAttack) {
      if (this.creep.attack(target) === ERR_NOT_IN_RANGE) {
        this.creep.moveTo(target, { maxRooms: 1, reusePath: 2, visualizePathStyle: { stroke: "#ff0000" } });
      }
      return;
    }

    if (hasRanged && range > 3) {
      this.creep.moveTo(target, { maxRooms: 1, range: 3, reusePath: 2, visualizePathStyle: { stroke: "#ff0000" } });
    }
  }
}
