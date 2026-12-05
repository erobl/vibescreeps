import { CreepJob } from "creeps/CreepJob";

export class Defender extends CreepJob {
  public run(): void {
    const targetRoom = this.creep.memory.targetRoom;
    if (targetRoom && this.creep.room.name !== targetRoom) {
      this.moveToTarget(new RoomPosition(25, 25, targetRoom), "#ff0000", 20);
      return;
    }

    const target = this.findPriorityHostile();

    if (target) {
      this.engageTarget(target);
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

    if (hasAttack) {
      if (this.creep.attack(target) === ERR_NOT_IN_RANGE) {
        this.creep.moveTo(target, { visualizePathStyle: { stroke: "#ff0000" }, reusePath: 2 });
      }
      return;
    }

    if (hasRanged && range > 3) {
      this.creep.moveTo(target, { range: 3, visualizePathStyle: { stroke: "#ff0000" }, reusePath: 2 });
    }
  }
}
