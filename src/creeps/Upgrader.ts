import { CreepJob } from "creeps/CreepJob";

export class Upgrader extends CreepJob {
  public run(): void {
    this.updateWorkingState();

    if (!this.creep.memory.working) {
      this.acquireEnergy(true);
      return;
    }

    this.upgradeController();
  }
}
