import { Builder } from "creeps/Builder";
import { Claimer } from "creeps/Claimer";
import { CreepJob } from "creeps/CreepJob";
import { Defender } from "creeps/Defender";
import { Harvester } from "creeps/Harvester";
import { Hauler } from "creeps/Hauler";
import { MineralHarvester } from "creeps/MineralHarvester";
import { Pioneer } from "creeps/Pioneer";
import { RemoteHarvester } from "creeps/RemoteHarvester";
import { RemoteHauler } from "creeps/RemoteHauler";
import { Reserver } from "creeps/Reserver";
import { Scout } from "creeps/Scout";
import { Upgrader } from "creeps/Upgrader";

export class CreepManager {
  private creeps: CreepJob[];

  public constructor() {
    this.creeps = [];
    for (const name in Game.creeps) {
      const creep = Game.creeps[name];
      if (!creep || creep.spawning || !creep.memory) {
        continue;
      }

      const job = this.createJob(creep);
      if (job) {
        this.creeps.push(job);
      }
    }
  }

  public run(): void {
    for (const job of this.creeps) {
      try {
        job.run();
      } catch (err) {
        console.log(`Error running creep ${job.creep.name} (${job.creep.memory.role}): ${String(err)}`);
      }
    }
  }

  private createJob(creep: Creep): CreepJob | null {
    switch (creep.memory.role) {
      case "harvester":
        return new Harvester(creep);
      case "hauler":
        return new Hauler(creep);
      case "upgrader":
        return new Upgrader(creep);
      case "builder":
        return new Builder(creep);
      case "defender":
        return new Defender(creep);
      case "mineralHarvester":
        return new MineralHarvester(creep);
      case "scout":
        return new Scout(creep);
      case "reserver":
        return new Reserver(creep);
      case "remoteHarvester":
        return new RemoteHarvester(creep);
      case "remoteHauler":
        return new RemoteHauler(creep);
      case "claimer":
        return new Claimer(creep);
      case "pioneer":
        return new Pioneer(creep);
      default:
        return null;
    }
  }
}
