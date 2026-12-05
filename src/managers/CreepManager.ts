import { CreepJob } from "creeps/CreepJob";
import { Harvester } from "creeps/Harvester";

export class CreepManager {
    creeps : CreepJob[];
    constructor() {
        this.creeps = [];
        for(var c in Game.creeps) {
            var creep = Game.creeps[c];
            if(creep.memory.role == "harvester") {
                var harvester = new Harvester(creep);
                this.creeps.push(harvester);
            }
        }
    }

    run() {
        for(var creep of this.creeps) {
            creep.run();
        }
    }
}
