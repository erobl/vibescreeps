import { CreepManager } from "managers/CreepManager";

export class WorldManager {
    defcon: number;
    roomqueue: number[];
    constructor() {
        this.manageMemory();
        this.defcon = Memory.defcon;
        this.roomqueue = Memory.roomqueue;
    }

    run() {
        this.manageMemory()

        var cm = new CreepManager();
        cm.run();

        if(Game.cpu.bucket > 9999) {
            Game.cpu.generatePixel()
        }
    }

    manageMemory() {
        for (const name in Memory.creeps) {
            if (!(name in Game.creeps)) {
                delete Memory.creeps[name];
                for(var room in Game.rooms) {
                    try {
                        delete Game.rooms[room].memory.creepAllocation[name];
                    } catch {
                        // nothing
                    }
                }
            }
        }

        if(Memory.defcon == undefined) {
            Memory.defcon = -1
        }

        if(Memory.roomqueue == undefined) {
            Memory.roomqueue = [];
        }

        if(Memory.stats == undefined) {
            Memory.stats = {};
        }

        if(Memory.stats["progress"] == undefined) {
            Memory.stats["progress"] = {};
        }

        if(Memory.stats["progressPercentage"] == undefined) {
            Memory.stats["progressPercentage"] = {};
        }

        if(Memory.stats["creepRoles"] == undefined) {
            Memory.stats["creepRoles"] = {};
        }

        if(Memory.stats["minCreepRoles"] == undefined) {
            Memory.stats["minCreepRoles"] = {};
        }
    }

}
