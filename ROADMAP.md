# VibeScreeps — Codebase Evaluation & Roadmap

## 1. Current State Evaluation

The project is built on `screeps-typescript-starter` (TypeScript + Rollup + ESLint/Prettier + Mocha unit tests + `ErrorMapper`). You have the beginnings of a clean manager/job architecture, **but nothing is currently running in the game loop yet.**

### What Exists Today
- **`src/main.ts`**: Defines extended `Memory`, `CreepMemory`, and `RoomMemory` interfaces (`defcon`, `roomqueue`, `stats`, `creepAllocation`, `containerSource`, `lowEnergyMode`, etc.). Currently only logs `Game.time` and deletes dead creep memory.
- **`src/managers/WorldManager.ts`**: Stubbed top-level manager that cleans dead creep memory (including `room.memory.creepAllocation`), initializes `Memory.defcon`, `Memory.roomqueue`, and `Memory.stats`, runs `CreepManager`, and calls `Game.cpu.generatePixel()` when the bucket is full.
- **`src/managers/CreepManager.ts`**: Iterates `Game.creeps`, wraps creeps with `role === "harvester"` in `Harvester`, and runs them.
- **`src/creeps/CreepJob.ts`**: Abstract base class for creep roles (`creep`, optional `source_room`, abstract `run()`).
- **`src/creeps/Harvester.ts`**: Static container-mining harvester that claims an unassigned `StructureContainer`, finds the closest `Source`, moves onto the container, and harvests it.

### Immediate Bugs & Blockers
1. **Main loop isn't wired up**: `src/main.ts` imports `CreepManager` (unused) and never instantiates or runs `WorldManager`. No creep logic executes on any tick.
2. **Uninitialized `RoomMemory` crash**: `Harvester` checks `creep.name in this.creep.room.memory.creepAllocation` without ensuring `creepAllocation` is initialized, which will throw a `TypeError` in any fresh room.
3. **No spawning system**: Nothing creates creeps, so a new room will sit idle at 0 creeps.
4. **RCL 1 bootstrap deadlock**: `Harvester` requires an existing `StructureContainer` to work. At RCL 1 you start with only a `StructureSpawn` and no containers, so static harvesters can't bootstrap the colony.
5. **Container/source pairing edge cases in `Harvester`**:
   - When a harvester claims a new container in `run()`, `this.sourceId` is not resolved until the next tick.
   - `FIND_STRUCTURES` for `STRUCTURE_CONTAINER` will match *any* container in the room (e.g., future controller/storage containers), not just containers adjacent to a source.
6. **Environment compatibility**: `Game.cpu.generatePixel()` only exists on the official MMO server; calling it unconditionally can throw on private servers or in Simulation mode.
7. **Lint/style debt**: Several files use `var` and `==` instead of `const`/`let` and `===`, and `WorldManager` calls `manageMemory()` twice per tick (in both `constructor` and `run`).

---

## 2. Next Steps Roadmap

### Phase 0: Wire Up & Fix Immediate Blockers
Get a clean, crash-free loop running and deployable to Simulation / private server.

- [x] **Wire `WorldManager` into `src/main.ts`**: Instantiate and call `worldManager.run()` inside `loop()`, and remove the duplicate dead-creep cleanup and unused `CreepManager` import from `src/main.ts`.
- [x] **Fix `WorldManager.ts`**:
  - Remove the duplicate `manageMemory()` call (keep it in `run()` only).
  - Guard `Game.cpu.generatePixel`: `if (Game.cpu.generatePixel && Game.cpu.bucket === 10000)`.
- [x] **Initialize `RoomMemory` safely**: Add a `RoomManager` (or helper in `WorldManager`) that initializes `room.memory.creepAllocation ??= {}`, `containerSource ??= {}`, `defcon`, etc., for all owned rooms before creeps run.
- [x] **Fix `Harvester.ts` bugs**:
  - Only consider containers within range 1 of a `Source` as harvesting containers.
  - Resolve `sourceId` immediately after claiming a container.
  - Clean up `var` / `==` to pass `npm run lint`.
- [x] **Verify toolchain**: Run `npm install`, `npm run lint`, `npm run build`, and `npm test`. (Fixed `rollup-plugin-typescript2` `include` glob in `rollup.config.js`).
- [ ] **Configure deployment credentials**: Copy `screeps.sample.json` to `screeps.json` and add your auth token / server details to enable `npm run push-main` / `push-sim` / `push-pserver`.

---

### Phase 1: RCL 1–2 — Self-Sustaining Colony (Bootstrap)
Goal: Drop a spawn in a fresh room and automatically grow to RCL 2+ without manual intervention.

- [x] **Create `RoomManager` (`src/managers/RoomManager.ts`)**:
  - Manage each owned room (`room.controller?.my`).
  - Track `energyAvailable`, `energyCapacityAvailable`, and `lowEnergyMode` (already typed in `RoomMemory`).
  - Coordinate spawning, creep role targets, and structures for that room.
- [x] **Create `SpawnManager` (`src/managers/SpawnManager.ts`)**:
  - Maintain target counts per role based on room state / RCL.
  - Scale creep bodies dynamically to `room.energyCapacityAvailable`.
  - **Deadlock / Recovery safeguard**: If the room has 0 harvesters/workers, immediately spawn a minimal 200–300 energy starter creep (`[WORK, CARRY, MOVE]`) using `room.energyAvailable` so the colony can always recover from a wipe.
- [x] **Add Bootstrap / Fallback Harvesting**:
  - Added mobile bootstrap mode to `Harvester` when no source containers or haulers exist, so early creeps harvest from a source and deliver energy directly to `Spawn` and `Extensions`.
- [x] **Implement Core Early Roles (`src/creeps/`) & register in `CreepManager`**:
  - [x] **`Upgrader`**: Collects energy (from container, storage, or source) and upgrades `room.controller` so it never downgrades and advances RCL.
  - [x] **`Builder`**: Collects energy and builds `FIND_CONSTRUCTION_SITES` (prioritizing spawns, extensions, containers, towers, storage, then roads). Falls back to repairing or upgrading when no construction sites exist.

---

### Phase 2: RCL 2–3 — Static Mining, Logistics & Defense
Goal: Transition from slow mobile workers to an efficient container-mining economy and survive NPC invaders.

- [x] **Separate Harvesting from Hauling**:
  - Use dedicated static `Harvester` creeps (`5 WORK, 1–2 MOVE`) sitting on source containers, dropping/depositing energy nonstop once haulers are active.
  - [x] **Implement `Hauler` / `Carrier` role**: Picks up energy from source containers and dropped resources (`FIND_DROPPED_RESOURCES` / tombstones) and delivers to:
    1. `Spawn` & `Extensions` (highest priority)
    2. `Towers`
    3. `Storage` / controller containers
- [x] **Implement Tower defense & repair (RCL 3)** (in `RoomManager.runTowers`):
  - Priority 1: Attack hostile creeps (`FIND_HOSTILE_CREEPS`).
  - Priority 2: Heal damaged friendly creeps (`FIND_MY_CREEPS`).
  - Priority 3: Repair decaying structures (containers, roads, ramparts/walls up to a 50k hit-point cap when tower energy > 50%).
- [x] **Wire up `defcon` active defense**:
  - Hostile scanning & tiered `room.memory.defcon` (`0` safe, `1` hostiles present, `2` spawn/base threatened).
  - Automatic Safe Mode activation (`room.controller.activateSafeMode()`) when `defcon >= 2` and no active defenses can stop the threat.
  - `Defender` creep role spawned automatically when hostiles appear and no active towers exist.

---

### Phase 3: RCL 4–5 — Storage, Scaling & Automation
Goal: Stabilize economy with `StructureStorage`, reduce manual flag/site placement, and optimize CPU.

- [ ] **Storage-centric logistics (RCL 4)**:
  - Haulers dump excess energy into `room.storage`.
  - Builders and Upgraders withdraw from `room.storage` (or a controller container/link).
  - Scale upgrader count dynamically based on stored energy (e.g., ramp up when `storage.store[RESOURCE_ENERGY] > 50_000`, throttle down in `lowEnergyMode`).
- [ ] **Link network (RCL 5+)**:
  - Place links next to sources, storage, and controller; transfer energy via links to cut hauler CPU and carry-part costs.
- [ ] **Automated Construction / Room Planning**:
  - Start simple: auto-place source containers (adjacent to each source), controller container, and roads between spawn/sources/controller.
  - Later: bunker or stamp-based layout planner for extensions, towers, storage, labs, and walls/ramparts.
- [ ] **CPU & Pathing Optimization**:
  - Cache paths (`reusePath`) or adopt a movement wrapper (e.g., stuck detection + creep swapping).
  - Avoid running expensive `room.find()` calls every tick inside every creep — cache per-tick room queries in `RoomManager`.

---

### Phase 4: RCL 6+ — Expansion, Remote Mining & Late Game
Goal: Grow into a multi-room empire.

- [ ] **Remote Mining**: Send `Scout`, `Reserver`, remote `Harvester`, and remote `Hauler` creeps into adjacent neutral rooms (using the `source_room` field you already added to `CreepJob`!).
- [ ] **Multi-Room Claiming (`roomqueue`)**: Use `Memory.roomqueue` to queue new rooms to claim with a `Claimer` and bootstrap with remote `Pioneer` builders from a parent room.
- [ ] **Minerals, Labs & Terminal (RCL 6+)**:
  - Build `Extractor` + mineral harvester.
  - Add `Terminal` trading/balancing between owned rooms and basic lab reactions/boosts.

---

## 3. Observability & Testing Checklist
- [ ] **Populate `Memory.stats`**: Record `Game.cpu.getUsed()`, `Game.cpu.bucket`, GCL, room RCL/progress, energy stored, and creep counts per role (already partially initialized in `WorldManager`).
- [ ] **Add `RoomVisual` HUD**: Draw a lightweight overlay per room showing RCL progress, energy available/capacity, active spawn progress, and creep counts by role.
- [ ] **Expand Unit Tests (`test/unit/`)**: Add tests for `WorldManager`, `SpawnManager` (especially 0-creep recovery), and creep role state transitions so refactors don't break your live colony.
