import { RoomCache } from "utils/RoomCache";

export interface LabPlan {
  input1: MineralConstant | MineralCompoundConstant;
  input2: MineralConstant | MineralCompoundConstant;
  output: MineralCompoundConstant;
  inputLab1Id?: Id<StructureLab>;
  inputLab2Id?: Id<StructureLab>;
  updatedAt: number;
}

export interface LabClusterAnchor {
  x: number;
  y: number;
}

const PLAN_INTERVAL = 50;
const MIN_REAGENT_STOCK = 500;
const MAX_COMPOUND_STOCK = 50000;

/**
 * Ordered list of useful lab reactions, from foundational tier-1 compounds (ZK, UL, G, OH)
 * through core combat/economy boosts.
 */
function getReactionPriority(): [
  MineralConstant | MineralCompoundConstant,
  MineralConstant | MineralCompoundConstant,
  MineralCompoundConstant
][] {
  return [
    [RESOURCE_ZYNTHIUM, RESOURCE_KEANIUM, RESOURCE_ZYNTHIUM_KEANITE],
    [RESOURCE_UTRIUM, RESOURCE_LEMERGIUM, RESOURCE_UTRIUM_LEMERGITE],
    [RESOURCE_ZYNTHIUM_KEANITE, RESOURCE_UTRIUM_LEMERGITE, RESOURCE_GHODIUM],
    [RESOURCE_HYDROGEN, RESOURCE_OXYGEN, RESOURCE_HYDROXIDE],
    [RESOURCE_GHODIUM, RESOURCE_HYDROGEN, RESOURCE_GHODIUM_HYDRIDE],
    [RESOURCE_GHODIUM, RESOURCE_OXYGEN, RESOURCE_GHODIUM_OXIDE],
    [RESOURCE_UTRIUM, RESOURCE_HYDROGEN, RESOURCE_UTRIUM_HYDRIDE],
    [RESOURCE_KEANIUM, RESOURCE_OXYGEN, RESOURCE_KEANIUM_OXIDE],
    [RESOURCE_LEMERGIUM, RESOURCE_OXYGEN, RESOURCE_LEMERGIUM_OXIDE],
    [RESOURCE_LEMERGIUM, RESOURCE_HYDROGEN, RESOURCE_LEMERGIUM_HYDRIDE],
    [RESOURCE_ZYNTHIUM, RESOURCE_HYDROGEN, RESOURCE_ZYNTHIUM_HYDRIDE]
  ];
}

/**
 * Manages RCL 6+ Lab classification, automatic reaction selection based on available
 * Terminal/Storage mineral stocks, and per-tick `runReaction()` execution.
 */
export class LabManager {
  private room: Room;

  public constructor(room: Room) {
    this.room = room;
  }

  public run(): void {
    const cache = RoomCache.get(this.room);
    const labs = cache.myStructures.filter(
      (s): s is StructureLab => s.structureType === STRUCTURE_LAB
    );
    if (labs.length < 3) {
      delete this.room.memory.labPlan;
      return;
    }

    const existingPlan = this.room.memory.labPlan;
    if (!existingPlan || Game.time - existingPlan.updatedAt >= PLAN_INTERVAL) {
      this.updatePlan(labs);
    }

    const plan = this.room.memory.labPlan;
    if (!plan || !plan.inputLab1Id || !plan.inputLab2Id) {
      return;
    }

    const inputLab1 = labs.find(l => l.id === plan.inputLab1Id);
    const inputLab2 = labs.find(l => l.id === plan.inputLab2Id);
    if (!inputLab1 || !inputLab2) {
      return;
    }

    if (
      inputLab1.mineralType !== plan.input1 ||
      inputLab2.mineralType !== plan.input2 ||
      (inputLab1.store[plan.input1] ?? 0) < LAB_REACTION_AMOUNT ||
      (inputLab2.store[plan.input2] ?? 0) < LAB_REACTION_AMOUNT
    ) {
      return;
    }

    for (const lab of labs) {
      if (lab.id === inputLab1.id || lab.id === inputLab2.id) {
        continue;
      }
      if (lab.cooldown > 0) {
        continue;
      }
      if (lab.mineralType && lab.mineralType !== plan.output) {
        continue;
      }
      if (lab.store.getFreeCapacity(plan.output) < LAB_REACTION_AMOUNT) {
        continue;
      }
      if (lab.pos.inRangeTo(inputLab1.pos, 2) && lab.pos.inRangeTo(inputLab2.pos, 2)) {
        lab.runReaction(inputLab1, inputLab2);
      }
    }
  }

  /**
   * Identifies the 2 input labs (using `labCluster` anchor if available, otherwise picking the
   * pair of labs that covers the maximum number of remaining labs within range 2).
   */
  public static classifyLabs(
    labs: StructureLab[],
    cluster?: LabClusterAnchor
  ): { inputLab1: StructureLab | null; inputLab2: StructureLab | null; outputLabs: StructureLab[] } {
    if (labs.length < 3) {
      return { inputLab1: null, inputLab2: null, outputLabs: [] };
    }

    if (cluster) {
      const i1 = labs.find(l => l.pos.x === cluster.x + 1 && l.pos.y === cluster.y + 1);
      const i2 = labs.find(l => l.pos.x === cluster.x + 2 && l.pos.y === cluster.y + 2);
      if (i1 && i2) {
        const clusterOutputs = labs.filter(l => l.id !== i1.id && l.id !== i2.id);
        return { inputLab1: i1, inputLab2: i2, outputLabs: clusterOutputs };
      }
    }

    let bestI1: StructureLab | null = null;
    let bestI2: StructureLab | null = null;
    let bestCoverage = -1;

    for (let i = 0; i < labs.length; i++) {
      for (let j = i + 1; j < labs.length; j++) {
        let coverage = 0;
        for (let k = 0; k < labs.length; k++) {
          if (k === i || k === j) {
            continue;
          }
          if (labs[k].pos.inRangeTo(labs[i].pos, 2) && labs[k].pos.inRangeTo(labs[j].pos, 2)) {
            coverage += 1;
          }
        }
        if (coverage > bestCoverage) {
          bestCoverage = coverage;
          bestI1 = labs[i];
          bestI2 = labs[j];
        }
      }
    }

    if (!bestI1 || !bestI2 || bestCoverage <= 0) {
      return { inputLab1: null, inputLab2: null, outputLabs: [] };
    }

    const outputLabs = labs.filter(l => l.id !== bestI1?.id && l.id !== bestI2?.id);
    return { inputLab1: bestI1, inputLab2: bestI2, outputLabs };
  }

  public static selectReaction(
    getStock: (resource: ResourceConstant) => number
  ): {
    input1: MineralConstant | MineralCompoundConstant;
    input2: MineralConstant | MineralCompoundConstant;
    output: MineralCompoundConstant;
  } | null {
    for (const [input1, input2, output] of getReactionPriority()) {
      if (
        getStock(input1) >= MIN_REAGENT_STOCK &&
        getStock(input2) >= MIN_REAGENT_STOCK &&
        getStock(output) < MAX_COMPOUND_STOCK
      ) {
        return { input1, input2, output };
      }
    }
    return null;
  }

  private updatePlan(labs: StructureLab[]): void {
    const { inputLab1, inputLab2 } = LabManager.classifyLabs(labs, this.room.memory.labCluster);
    if (!inputLab1 || !inputLab2) {
      delete this.room.memory.labPlan;
      return;
    }

    const terminal = this.room.terminal;
    const storage = this.room.storage;
    const getStock = (resource: ResourceConstant): number => {
      let total = 0;
      if (terminal) {
        total += terminal.store[resource] ?? 0;
      }
      if (storage) {
        total += storage.store[resource] ?? 0;
      }
      if (inputLab1.mineralType === resource) {
        total += inputLab1.store[resource] ?? 0;
      }
      if (inputLab2.mineralType === resource) {
        total += inputLab2.store[resource] ?? 0;
      }
      return total;
    };

    const selected = LabManager.selectReaction(getStock);
    if (!selected) {
      delete this.room.memory.labPlan;
      return;
    }

    this.room.memory.labPlan = {
      input1: selected.input1,
      input2: selected.input2,
      inputLab1Id: inputLab1.id,
      inputLab2Id: inputLab2.id,
      output: selected.output,
      updatedAt: Game.time
    };
  }
}
