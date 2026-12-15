const TERMINAL_INTERVAL = 20;
const ENERGY_SEND_CHUNK = 5000;
const MINERAL_SEND_CHUNK = 2000;
const MINERAL_SURPLUS_THRESHOLD = 5000;
const MINERAL_TARGET_MIN = 2000;
const MINERAL_SELL_THRESHOLD = 15000;
const MINERAL_SELL_RESERVE = 10000;
const MINERAL_SELL_CHUNK = 5000;
const MIN_SELL_PRICE = 0.05;

function getBaseMinerals(): MineralConstant[] {
  return [
    RESOURCE_HYDROGEN,
    RESOURCE_OXYGEN,
    RESOURCE_UTRIUM,
    RESOURCE_LEMERGIUM,
    RESOURCE_KEANIUM,
    RESOURCE_ZYNTHIUM,
    RESOURCE_CATALYST
  ];
}

/**
 * Manages RCL 6+ Terminal logistics:
 * 1. Inter-room energy balancing (prioritizing DEFCON >= 2 siege rooms, then low-storage colonies).
 * 2. Inter-room base mineral sharing so every RCL 6+ room can run lab reactions.
 * 3. Conservative market selling when raw minerals pile up past 25k in the Terminal.
 */
export class TerminalManager {
  private room: Room;

  public constructor(room: Room) {
    this.room = room;
  }

  public run(): void {
    const terminal = this.room.terminal;
    const storage = this.room.storage;
    if (!terminal || terminal.cooldown > 0) {
      return;
    }

    if (typeof Memory !== "undefined" && Memory.liquidate) {
      if (Game.time % 10 === 0) {
        this.liquidateAll(terminal);
      }
      return;
    }

    if (Game.time % TERMINAL_INTERVAL !== 0 || !storage) {
      return;
    }

    if (this.balanceEnergy(terminal, storage)) {
      return;
    }

    if (this.shareMinerals(terminal)) {
      return;
    }

    this.sellExcessMinerals(terminal);
  }

  private liquidateAll(terminal: StructureTerminal): boolean {
    if (!Game.market || !Game.market.getAllOrders) {
      return false;
    }

    const terminalEnergy = terminal.store[RESOURCE_ENERGY] ?? 0;

    // 1. Sell all non-energy resources (minerals & compounds) first
    for (const resourceType in terminal.store) {
      const res = resourceType as ResourceConstant;
      if (res === RESOURCE_ENERGY) {
        continue;
      }
      const stock = terminal.store[res] ?? 0;
      if (stock <= 0) {
        continue;
      }

      const orders = Game.market
        .getAllOrders({ resourceType: res, type: ORDER_BUY })
        .filter(o => o.roomName && o.amount > 0 && o.price > 0)
        .sort((a, b) => b.price - a.price);

      for (const order of orders) {
        if (!order.roomName) {
          continue;
        }
        let dealAmt = Math.min(stock, order.amount);
        let txCost = Game.market.calcTransactionCost(dealAmt, this.room.name, order.roomName);
        if (txCost > terminalEnergy && txCost > 0) {
          dealAmt = Math.floor((dealAmt * terminalEnergy) / txCost);
          if (dealAmt <= 0) {
            continue;
          }
          txCost = Game.market.calcTransactionCost(dealAmt, this.room.name, order.roomName);
        }
        if (dealAmt > 0 && txCost <= terminalEnergy) {
          if (Game.market.deal(order.id, dealAmt, this.room.name) === OK) {
            return true;
          }
        }
      }
    }

    // 2. Once non-energy resources are cleared, sell remaining energy above 500
    if (terminalEnergy < 500) {
      return false;
    }
    const energyOrders = Game.market
      .getAllOrders({ resourceType: RESOURCE_ENERGY, type: ORDER_BUY })
      .filter(o => o.roomName && o.amount > 0 && o.price > 0)
      .sort((a, b) => b.price - a.price);

    for (const order of energyOrders) {
      if (!order.roomName) {
        continue;
      }
      const unitCost = Game.market.calcTransactionCost(1000, this.room.name, order.roomName) / 1000;
      const maxAffordable = Math.floor(terminalEnergy / (1 + unitCost));
      const dealAmt = Math.min(maxAffordable, order.amount);
      if (dealAmt < 100) {
        continue;
      }
      const txCost = Game.market.calcTransactionCost(dealAmt, this.room.name, order.roomName);
      if (dealAmt + txCost <= terminalEnergy) {
        if (Game.market.deal(order.id, dealAmt, this.room.name) === OK) {
          return true;
        }
      }
    }

    return false;
  }

  private balanceEnergy(terminal: StructureTerminal, storage: StructureStorage): boolean {
    if (storage.store[RESOURCE_ENERGY] < 100000 || terminal.store[RESOURCE_ENERGY] < ENERGY_SEND_CHUNK * 2) {
      return false;
    }

    // Prioritize owned rooms under siege (DEFCON >= 2), then lowest-storage owned room below 50k
    let bestTarget: Room | null = null;
    let bestScore = Number.MAX_SAFE_INTEGER;

    for (const roomName in Game.rooms) {
      if (roomName === this.room.name) {
        continue;
      }
      const other = Game.rooms[roomName];
      if (!other.controller || !other.controller.my || !other.terminal) {
        continue;
      }
      if (other.terminal.store.getFreeCapacity(RESOURCE_ENERGY) < ENERGY_SEND_CHUNK) {
        continue;
      }

      const otherStorageEnergy = other.storage ? other.storage.store[RESOURCE_ENERGY] : 0;
      const underSiege = (other.memory.defcon ?? 0) >= 2 && otherStorageEnergy < 100000;
      if (!underSiege && otherStorageEnergy >= 50000) {
        continue;
      }

      const score = underSiege ? otherStorageEnergy - 1000000 : otherStorageEnergy;
      if (score < bestScore) {
        bestScore = score;
        bestTarget = other;
      }
    }

    if (!bestTarget) {
      return false;
    }

    const txCost = Game.market.calcTransactionCost(ENERGY_SEND_CHUNK, this.room.name, bestTarget.name);
    if (terminal.store[RESOURCE_ENERGY] >= ENERGY_SEND_CHUNK + txCost) {
      return terminal.send(RESOURCE_ENERGY, ENERGY_SEND_CHUNK, bestTarget.name, "Empire energy balance") === OK;
    }
    return false;
  }

  private shareMinerals(terminal: StructureTerminal): boolean {
    if (terminal.store[RESOURCE_ENERGY] < 5000) {
      return false;
    }

    for (const mineral of getBaseMinerals()) {
      const amount = terminal.store[mineral] ?? 0;
      if (amount < MINERAL_SURPLUS_THRESHOLD) {
        continue;
      }

      let bestTarget: Room | null = null;
      let lowestStock = MINERAL_TARGET_MIN;

      for (const roomName in Game.rooms) {
        if (roomName === this.room.name) {
          continue;
        }
        const other = Game.rooms[roomName];
        if (!other.controller || !other.controller.my || !other.terminal) {
          continue;
        }
        if (other.terminal.store.getFreeCapacity(mineral) < MINERAL_SEND_CHUNK) {
          continue;
        }

        const otherStock =
          (other.terminal.store[mineral] ?? 0) + (other.storage ? other.storage.store[mineral] ?? 0 : 0);
        if (otherStock < lowestStock) {
          lowestStock = otherStock;
          bestTarget = other;
        }
      }

      if (!bestTarget) {
        continue;
      }

      const txCost = Game.market.calcTransactionCost(MINERAL_SEND_CHUNK, this.room.name, bestTarget.name);
      if (terminal.store[RESOURCE_ENERGY] >= txCost + 1000) {
        return terminal.send(mineral, MINERAL_SEND_CHUNK, bestTarget.name, `Share ${mineral}`) === OK;
      }
    }

    return false;
  }

  private sellExcessMinerals(terminal: StructureTerminal): boolean {
    if (terminal.store[RESOURCE_ENERGY] < 5000 || !Game.market || !Game.market.getAllOrders) {
      return false;
    }

    for (const mineral of getBaseMinerals()) {
      const stock = terminal.store[mineral] ?? 0;
      if (stock < MINERAL_SELL_THRESHOLD) {
        continue;
      }

      const orders = Game.market.getAllOrders({ resourceType: mineral, type: ORDER_BUY });
      let bestOrder: Order | null = null;
      let bestPrice = MIN_SELL_PRICE;

      for (const order of orders) {
        if (!order.roomName || order.amount < 500 || order.price < bestPrice) {
          continue;
        }
        const sellAmount = Math.min(MINERAL_SELL_CHUNK, order.amount, stock - MINERAL_SELL_RESERVE);
        if (sellAmount < 500) {
          continue;
        }
        const txCost = Game.market.calcTransactionCost(sellAmount, this.room.name, order.roomName);
        if (txCost > sellAmount || terminal.store[RESOURCE_ENERGY] < txCost + 1000) {
          continue;
        }
        bestPrice = order.price;
        bestOrder = order;
      }

      if (bestOrder && bestOrder.roomName) {
        const sellAmount = Math.min(MINERAL_SELL_CHUNK, bestOrder.amount, stock - MINERAL_SELL_RESERVE);
        if (Game.market.deal(bestOrder.id, sellAmount, this.room.name) === OK) {
          return true;
        }
      }
    }

    return false;
  }
}
