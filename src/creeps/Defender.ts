import { CreepJob } from "creeps/CreepJob";

export class Defender extends CreepJob {
  public run(): void {
    const target = this.findPriorityHostile();

    if (target) {
      this.engageTarget(target);
      return;
    }

    // No hostiles: rally near the primary spawn without blocking it
    const spawns = this.creep.room.find(FIND_MY_SPAWNS);
    if (spawns.length > 0 && !this.creep.pos.inRangeTo(spawns[0].pos, 4)) {
      this.creep.moveTo(spawns[0], { range: 3, visualizePathStyle: { stroke: "#ff3333" }, reusePath: 10 });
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
