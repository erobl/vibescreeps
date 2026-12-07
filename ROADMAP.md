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

- [x] **Storage-Based Creep Scaling & Zero-Walk Upgrading (High Impact — cuts RCL 8 ~85d → ~46d in sim)**:
  - Scale `Upgrader` and `Builder` body sizes (not just counts) based on `room.storage.store[RESOURCE_ENERGY]`:
    - Low storage (`< 20,000`): throttle to 1 small upgrader (6 parts max).
    - Healthy storage (`50,000 – 200,000`): spawn `WORK`-heavy upgraders (`8–12 WORK`) and larger builders (up to 24 parts).
    - Overflowing storage (`> 250,000`): spawn up to 4 heavy upgraders (`15 WORK` cap at RCL 8) and pause remote harvesting if storage > `750,000`.
  - Updated `Upgrader` to prefer withdrawing from the controller container (within range 3 of controller) so upgraders spend 0 ticks walking.
- [x] **Link network (RCL 5+)**:
  - Auto-places Controller Link, Storage Link, and RCL 6+ Source Links in `RoomPlanner`, beams energy automatically via `LinkManager`, and integrates with `Upgrader`, `Hauler`, and RCL 6+ `Harvester`.
- [x] **Automated Construction / Room Planning (v1)**:
  - Implemented `RoomPlanner` to auto-place source containers, Manhattan-rhombus checkerboard extensions, towers, controller container, storage, links, core roads, and next-RCL `RoomVisual` build previews.
  - [x] Perimeter walls/ramparts planner (`WallPlanner` Dinic Max-Flow Min-Cut + shortest-path minimum rampart selector).
  - [ ] Later: RCL 6+ labs/terminal/extractor placement and multi-spawn support (RCL 7–8).
- [x] **CPU & Pathing Optimization**:
  - [x] Added path reuse (`reusePath: 5`) + stuck-creep detection in `CreepJob.moveToTarget`.
  - [x] Avoid running repeated `room.find()` calls every tick inside every creep — per-tick `RoomCache` implemented.

---

### Phase 4: RCL 6+ — Expansion, Remote Mining & Late Game
Goal: Grow into a multi-room empire.

- [x] **Remote Mining (RCL 4+ Storage-gated)**: Implemented `Scout`, `Reserver`, `RemoteHarvester`, `RemoteHauler`, and remote `Defender` dispatch (auto-activates once RCL 4 + Storage are online).
- [x] **Multi-Room Claiming (`roomqueue`)**: Implemented `Claimer`, `Pioneer`, `RoomPlanner.planInitialSpawn`, and `global.expand(roomName)` via `Memory.roomqueue`.
- [ ] **Minerals, Labs & Terminal (RCL 6+)**:
  - Build `Extractor` + mineral harvester (`Z` in `W29S22`, `K` in `W29S24`, Ultra `U` in `W28S25`).
  - Add `Terminal` trading/balancing between owned rooms and basic lab reactions/boosts.
- [ ] **PvP Defense (Before Respawn Zone Drops)**:
  - Tower focus-fire targeting, rampart-hugging defenders, and dynamic wall/rampart fortification caps.

---

## 3. Observability & Testing Checklist
- [x] **Populate `Memory.stats`**: Records tick, CPU used/limit/bucket, per-room controller progress & %, and creep counts by role in `WorldManager`.
- [x] **Add `RoomVisual` HUD**: Lightweight per-room overlay in `RoomManager` showing RCL %, energy, creep counts, and DEFCON alerts.
- [x] **Local Status CLI (`npm run status`)**: Live terminal dashboard (`scripts/status.js`) pulling room objects, 1h economy analytics, creep roster, and `--map` 50×50 room renderer via `SCREEPS_TOKEN`.
- [x] **Expand Unit Tests (`test/unit/`)**: Covered `main`, `WorldManager`, `SpawnManager`, `LinkManager`, `WallPlanner`, `RoomPlanner`, `Hauler`, and `Upgrader`.
