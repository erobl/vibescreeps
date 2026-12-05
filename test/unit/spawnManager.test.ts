import { assert } from "chai";
import { SpawnManager } from "../../src/managers/SpawnManager";

describe("SpawnManager.buildBody", () => {
  before(() => {
    // Define Screeps body part constants in the Node test environment
    (global as any).WORK = "work";
    (global as any).CARRY = "carry";
    (global as any).MOVE = "move";
    (global as any).ATTACK = "attack";
    (global as any).TOUGH = "tough";
    (global as any).CLAIM = "claim";
  });

  it("returns empty body if energy is below 200", () => {
    assert.deepEqual(SpawnManager.buildBody("harvester", 150), []);
  });

  it("builds a 200-energy starter worker for emergency recovery", () => {
    assert.deepEqual(SpawnManager.buildBody("harvester", 200), ["work", "carry", "move"]);
  });

  it("uses leftover 100 energy for WORK at 300 capacity and MOVE at 350", () => {
    assert.deepEqual(SpawnManager.buildBody("upgrader", 300), ["work", "carry", "move", "work"]);
    assert.deepEqual(SpawnManager.buildBody("upgrader", 350), ["work", "carry", "move", "work", "move"]);
  });

  it("scales static harvester up to 5 WORK parts + 2 MOVE", () => {
    assert.deepEqual(SpawnManager.buildBody("harvester", 600, true), [
      "work",
      "work",
      "move",
      "work",
      "work",
      "work",
      "move"
    ]);
  });

  it("scales hauler as CARRY/MOVE pairs up to 16 parts", () => {
    assert.deepEqual(SpawnManager.buildBody("hauler", 300), ["carry", "move", "carry", "move", "carry", "move"]);
    assert.equal(SpawnManager.buildBody("hauler", 5000).length, 16);
  });

  it("builds defender bodies across RCL 1 and higher budgets", () => {
    assert.deepEqual(SpawnManager.buildBody("defender", 150), []);
    assert.deepEqual(SpawnManager.buildBody("defender", 200), ["tough", "move", "attack", "move"]);
    assert.deepEqual(SpawnManager.buildBody("defender", 300), ["attack", "move", "attack", "move"]);
    assert.deepEqual(SpawnManager.buildBody("defender", 600), [
      "tough",
      "move",
      "tough",
      "move",
      "attack",
      "move",
      "attack",
      "move",
      "attack",
      "move"
    ]);
  });

  it("builds remote mining bodies (scout, reserver, remoteHarvester, remoteHauler)", () => {
    assert.deepEqual(SpawnManager.buildBody("scout", 50), ["move"]);
    assert.deepEqual(SpawnManager.buildBody("reserver", 650), ["claim", "move"]);
    assert.deepEqual(SpawnManager.buildBody("reserver", 1300), ["claim", "claim", "move", "move"]);
    assert.deepEqual(SpawnManager.buildBody("remoteHarvester", 700), [
      "work",
      "work",
      "carry",
      "move",
      "work",
      "work",
      "work",
      "move",
      "move"
    ]);
    assert.equal(SpawnManager.buildBody("remoteHauler", 1300).length, 20);
  });
});
