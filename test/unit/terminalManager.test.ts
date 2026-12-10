import "../../src/main";
import { assert } from "chai";
import { TerminalManager } from "../../src/managers/TerminalManager";

describe("TerminalManager", () => {
  before(() => {
    const g = global as any;
    g.OK = 0;
    g.ORDER_BUY = "buy";
    g.RESOURCE_ENERGY = "energy";
    g.RESOURCE_HYDROGEN = "H";
    g.RESOURCE_OXYGEN = "O";
    g.RESOURCE_UTRIUM = "U";
    g.RESOURCE_LEMERGIUM = "L";
    g.RESOURCE_KEANIUM = "K";
    g.RESOURCE_ZYNTHIUM = "Z";
    g.RESOURCE_CATALYST = "X";
  });

  it("shares surplus base minerals with owned RCL 6+ rooms below target stock", () => {
    const sent: { resource: ResourceConstant; amount: number; dest: string }[] = [];

    const roomA: any = {
      controller: { my: true },
      memory: { defcon: 0 },
      name: "W29S22",
      storage: { store: { [RESOURCE_ENERGY]: 150000 } },
      terminal: {
        cooldown: 0,
        send(resource: ResourceConstant, amount: number, dest: string) {
          sent.push({ amount, dest, resource });
          return OK;
        },
        store: {
          [RESOURCE_ENERGY]: 10000,
          [RESOURCE_ZYNTHIUM]: 8000,
          getFreeCapacity: () => 100000
        }
      }
    };

    const roomB: any = {
      controller: { my: true },
      memory: { defcon: 0 },
      name: "W29S24",
      storage: { store: { [RESOURCE_ENERGY]: 120000 } },
      terminal: {
        cooldown: 0,
        store: {
          [RESOURCE_ENERGY]: 10000,
          [RESOURCE_ZYNTHIUM]: 0,
          getFreeCapacity: () => 100000
        }
      }
    };

    (global as any).Game = {
      market: {
        calcTransactionCost: () => 400,
        getAllOrders: () => []
      },
      rooms: { W29S22: roomA, W29S24: roomB },
      time: 20
    };

    new TerminalManager(roomA).run();
    assert.equal(sent.length, 1);
    assert.equal(sent[0].resource, RESOURCE_ZYNTHIUM);
    assert.equal(sent[0].amount, 2000);
    assert.equal(sent[0].dest, "W29S24");
  });

  it("sells excess raw minerals above 25k on profitable market buy orders", () => {
    const deals: { orderId: string; amount: number; roomName: string }[] = [];

    const roomA: any = {
      controller: { my: true },
      memory: { defcon: 0 },
      name: "W28S25",
      storage: { store: { [RESOURCE_ENERGY]: 150000 } },
      terminal: {
        cooldown: 0,
        send: () => OK,
        store: {
          [RESOURCE_ENERGY]: 10000,
          [RESOURCE_UTRIUM]: 30000,
          getFreeCapacity: () => 100000
        }
      }
    };

    (global as any).Game = {
      market: {
        calcTransactionCost: () => 1200,
        deal(orderId: string, amount: number, roomName: string) {
          deals.push({ amount, orderId, roomName });
          return OK;
        },
        getAllOrders: () => [
          { amount: 10000, id: "low_order", price: 0.01, roomName: "W10S10" },
          { amount: 4000, id: "good_order", price: 0.25, roomName: "W25S25" }
        ]
      },
      rooms: { W28S25: roomA },
      time: 40
    };

    new TerminalManager(roomA).run();
    assert.equal(deals.length, 1);
    assert.equal(deals[0].orderId, "good_order");
    assert.equal(deals[0].amount, 4000);
    assert.equal(deals[0].roomName, "W28S25");
  });
});
