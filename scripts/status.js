#!/usr/bin/env node
"use strict";

const fs = require("fs");
const http = require("http");
const https = require("https");
const path = require("path");
const zlib = require("zlib");

const args = process.argv.slice(2);
const destIndex = args.indexOf("--dest");
const dest = destIndex !== -1 && args[destIndex + 1] ? args[destIndex + 1] : "main";
const asJson = args.includes("--json");
const showMap = args.includes("--map");

const DEFAULT_DESTS = {
  main: { protocol: "https", hostname: "screeps.com", port: 443, path: "/", branch: "main" },
  sim: { protocol: "https", hostname: "screeps.com", port: 443, path: "/", branch: "sim" },
  season: { protocol: "https", hostname: "screeps.com", port: 443, path: "/season", branch: "main" }
};

const CONTROLLER_LEVELS = {
  1: 200,
  2: 45000,
  3: 135000,
  4: 405000,
  5: 1215000,
  6: 3645000,
  7: 10935000
};

const configPath = path.resolve(__dirname, "..", "screeps.json");
let cfg;
if (fs.existsSync(configPath)) {
  const allConfig = JSON.parse(fs.readFileSync(configPath, "utf8"));
  cfg = allConfig[dest] ? { ...allConfig[dest] } : null;
  if (cfg && process.env.SCREEPS_TOKEN) {
    cfg.token = process.env.SCREEPS_TOKEN;
  }
} else if (process.env.SCREEPS_TOKEN && DEFAULT_DESTS[dest]) {
  cfg = { ...DEFAULT_DESTS[dest], token: process.env.SCREEPS_TOKEN };
}

if (!cfg) {
  console.error(`Error: destination "${dest}" not configured. Set SCREEPS_TOKEN or create screeps.json.`);
  process.exit(1);
}

const COLORS = {
  reset: "\x1b[0m",
  bold: "\x1b[1m",
  dim: "\x1b[2m",
  green: "\x1b[32m",
  yellow: "\x1b[33m",
  red: "\x1b[31m",
  cyan: "\x1b[36m",
  magenta: "\x1b[35m",
  blue: "\x1b[34m",
  gray: "\x1b[90m"
};

function c(color, text) {
  return `${COLORS[color]}${text}${COLORS.reset}`;
}

function progressBar(current, total, width = 18) {
  const ratio = total > 0 ? Math.min(1, Math.max(0, current / total)) : 0;
  const filled = Math.round(ratio * width);
  const pct = (ratio * 100).toFixed(1);
  return `[${"█".repeat(filled)}${"░".repeat(width - filled)}] ${pct}%`;
}

function apiGet(apiPath) {
  return new Promise((resolve, reject) => {
    const transport = cfg.protocol === "http" ? http : https;
    const basePath = (cfg.path || "/").replace(/\/$/, "");
    const headers = {};
    if (cfg.token) {
      headers["X-Token"] = cfg.token;
    }

    const req = transport.request(
      {
        hostname: cfg.hostname,
        port: cfg.port || (cfg.protocol === "http" ? 80 : 443),
        path: `${basePath}${apiPath}`,
        method: "GET",
        headers
      },
      res => {
        let body = "";
        res.on("data", chunk => (body += chunk));
        res.on("end", () => {
          try {
            resolve(JSON.parse(body));
          } catch {
            reject(new Error(`Unexpected response (HTTP ${res.statusCode}): ${body.slice(0, 200)}`));
          }
        });
      }
    );

    req.on("error", reject);
    req.end();
  });
}

function decodeMemory(memResponse) {
  if (!memResponse || !memResponse.data) {
    return {};
  }
  if (typeof memResponse.data === "string" && memResponse.data.startsWith("gz:")) {
    const raw = zlib.gunzipSync(Buffer.from(memResponse.data.slice(3), "base64")).toString("utf8");
    return JSON.parse(raw);
  }
  return memResponse.data;
}

function computeGclLevel(gcl) {
  if (!gcl || gcl <= 0) {
    return 1;
  }
  return Math.floor(Math.pow(gcl / 1000000, 1 / 2.4)) + 1;
}

function sumStat(series) {
  if (!Array.isArray(series)) {
    return 0;
  }
  return series.reduce((sum, pt) => sum + (pt && typeof pt.value === "number" ? pt.value : 0), 0);
}

function renderRoomMap(terrainStr, objects, memory, myUserId) {
  if (!terrainStr || terrainStr.length !== 2500) {
    return ["(terrain unavailable)"];
  }

  // Build 50x50 grid of display tokens
  const grid = Array.from({ length: 50 }, (_, y) =>
    Array.from({ length: 50 }, (_, x) => {
      const ch = terrainStr[y * 50 + x];
      if (ch === "1" || ch === "3") {
        return c("gray", "██");
      }
      if (ch === "2") {
        return c("green", "░░");
      }
      return c("dim", "··");
    })
  );

  // Layer 1: roads & walls/ramparts
  for (const o of objects) {
    if (o.x == null || o.y == null) continue;
    if (o.type === "road") grid[o.y][o.x] = c("dim", "==");
    if (o.type === "constructedWall") grid[o.y][o.x] = c("gray", "##");
    if (o.type === "rampart") grid[o.y][o.x] = c("green", "[]");
  }

  // Layer 2: construction sites
  for (const o of objects) {
    if (o.type === "constructionSite" && o.x != null && o.y != null) {
      grid[o.y][o.x] = c("yellow", "++");
    }
  }

  // Layer 3: key structures & resources
  for (const o of objects) {
    if (o.x == null || o.y == null) continue;
    if (o.type === "source") grid[o.y][o.x] = c("yellow", "EE");
    else if (o.type === "mineral") grid[o.y][o.x] = c("magenta", "MM");
    else if (o.type === "controller") grid[o.y][o.x] = c("cyan", "CC");
    else if (o.type === "container") grid[o.y][o.x] = c("yellow", "UU");
    else if (o.type === "extension") grid[o.y][o.x] = c("cyan", "oo");
    else if (o.type === "tower") grid[o.y][o.x] = c("red", "TT");
    else if (o.type === "storage") grid[o.y][o.x] = c("blue", "ST");
    else if (o.type === "spawn") grid[o.y][o.x] = c("bold", c("cyan", "SP"));
  }

  // Layer 4: creeps (highest priority)
  const roleGlyph = {
    harvester: c("green", "H "),
    hauler: c("yellow", "L "),
    upgrader: c("cyan", "U "),
    builder: c("magenta", "B "),
    defender: c("red", "D ")
  };
  for (const o of objects) {
    if (o.type !== "creep" || o.x == null || o.y == null) continue;
    if (o.user !== myUserId) {
      grid[o.y][o.x] = c("red", "!!");
    } else {
      const mem = memory.creeps && memory.creeps[o.name];
      const role = mem && mem.role ? mem.role : "unknown";
      grid[o.y][o.x] = roleGlyph[role] || c("bold", "@ ");
    }
  }

  const lines = [];
  for (let y = 0; y < 50; y++) {
    const rowLabel = String(y).padStart(2, "0");
    lines.push(`  ${c("dim", rowLabel)} ${grid[y].join("")}`);
  }
  lines.push(
    `     ${c("bold", "Legend:")} ${c("cyan", "SP")}=Spawn ${c("cyan", "CC")}=Controller ${c("yellow", "EE")}=Source ${c("yellow", "UU")}=Container ${c("yellow", "++")}=Site ${c("cyan", "oo")}=Ext ${c("red", "TT")}=Tower | ${c("green", "H")}=Harv ${c("yellow", "L")}=Haul ${c("cyan", "U")}=Upg ${c("magenta", "B")}=Bld ${c("red", "D")}=Def ${c("red", "!!")}=Hostile`
  );
  return lines;
}

async function main() {
  const [me, branchesRes] = await Promise.all([apiGet("/api/auth/me"), apiGet("/api/user/branches")]);
  if (!me || !me._id) {
    throw new Error(`Authentication failed: ${JSON.stringify(me)}`);
  }

  const roomsRes = await apiGet(`/api/user/rooms?id=${encodeURIComponent(me._id)}`);
  const activeBranch =
    branchesRes.list && branchesRes.list.find(b => b.activeWorld)
      ? branchesRes.list.find(b => b.activeWorld).branch
      : "unknown";

  const shardsMap = roomsRes.shards || {};
  const activeShards = Object.keys(shardsMap).filter(s => Array.isArray(shardsMap[s]) && shardsMap[s].length > 0);

  const report = {
    username: me.username,
    gclLevel: computeGclLevel(me.gcl),
    gcl: me.gcl,
    cpuLimit: me.cpu,
    activeBranch,
    shards: {}
  };

  for (const shard of activeShards) {
    const memRes = await apiGet(`/api/user/memory?shard=${encodeURIComponent(shard)}`);
    const memory = decodeMemory(memRes);
    const roomNames = shardsMap[shard];

    const shardReport = {
      time: memory.stats && memory.stats.time ? memory.stats.time : null,
      cpu: memory.stats && memory.stats.cpu ? memory.stats.cpu : null,
      defcon: memory.defcon ?? 0,
      rooms: []
    };

    for (const roomName of roomNames) {
      const reqs = [
        apiGet(`/api/game/room-objects?room=${encodeURIComponent(roomName)}&shard=${encodeURIComponent(shard)}`),
        apiGet(
          `/api/game/room-overview?room=${encodeURIComponent(roomName)}&shard=${encodeURIComponent(shard)}&interval=8`
        )
      ];
      if (showMap) {
        reqs.push(
          apiGet(
            `/api/game/room-terrain?room=${encodeURIComponent(roomName)}&shard=${encodeURIComponent(shard)}&encoded=1`
          )
        );
      }

      const [objsRes, overviewRes, terrainRes] = await Promise.all(reqs);
      const objects = objsRes.objects || [];

      const controller = objects.find(o => o.type === "controller");
      const spawns = objects.filter(o => o.type === "spawn");
      const extensions = objects.filter(o => o.type === "extension");
      const containers = objects.filter(o => o.type === "container");
      const towers = objects.filter(o => o.type === "tower");
      const storage = objects.find(o => o.type === "storage");
      const roads = objects.filter(o => o.type === "road");
      const sources = objects.filter(o => o.type === "source");
      const mineral = objects.find(o => o.type === "mineral");
      const sites = objects.filter(o => o.type === "constructionSite");
      const droppedEnergy = objects
        .filter(o => o.type === "energy" || (o.type === "resource" && o.resourceType === "energy"))
        .reduce((sum, r) => sum + (r.energy || r.amount || 0), 0);
      const tombstoneEnergy = objects
        .filter(o => o.type === "tombstone")
        .reduce((sum, t) => sum + (t.store ? t.store.energy || 0 : 0), 0);
      const myCreeps = objects.filter(o => o.type === "creep" && o.user === me._id);
      const hostiles = objects.filter(o => o.type === "creep" && o.user !== me._id);

      const energyAvailable =
        spawns.reduce((sum, s) => sum + (s.store ? s.store.energy || 0 : 0), 0) +
        extensions.reduce((sum, e) => sum + (e.store ? e.store.energy || 0 : 0), 0);
      const energyCapacity =
        spawns.reduce((sum, s) => sum + (s.storeCapacityResource ? s.storeCapacityResource.energy || 300 : 300), 0) +
        extensions.reduce(
          (sum, e) => sum + (e.storeCapacityResource ? e.storeCapacityResource.energy || 50 : 50),
          0
        );

      const roleCounts = {};
      const creepDetails = myCreeps.map(creep => {
        const mem = memory.creeps && memory.creeps[creep.name];
        const role = mem && mem.role ? mem.role : "unknown";
        roleCounts[role] = (roleCounts[role] || 0) + 1;
        const carryParts = Array.isArray(creep.body) ? creep.body.filter(b => b.type === "carry").length : 0;
        const ttl = creep.ageTime && shardReport.time ? Math.max(0, creep.ageTime - shardReport.time) : null;
        return {
          name: creep.name,
          role,
          working: mem ? Boolean(mem.working) : false,
          energy: creep.store ? creep.store.energy || 0 : 0,
          capacity: carryParts * 50,
          ttl,
          x: creep.x,
          y: creep.y
        };
      });

      const rcl = controller ? controller.level : 0;
      const progress = controller ? controller.progress || 0 : 0;
      const progressTotal =
        controller && controller.progressTotal ? controller.progressTotal : CONTROLLER_LEVELS[rcl] || 0;
      const ticksToDowngrade =
        controller && controller.downgradeTime && shardReport.time
          ? Math.max(0, controller.downgradeTime - shardReport.time)
          : null;

      const ovStats = (overviewRes && overviewRes.stats) || {};
      const economy = {
        harvested: sumStat(ovStats.energyHarvested),
        upgraded: sumStat(ovStats.energyControl),
        construction: sumStat(ovStats.energyConstruction),
        spawning: sumStat(ovStats.energyCreeps)
      };

      const terrainStr =
        terrainRes && Array.isArray(terrainRes.terrain) && terrainRes.terrain[0]
          ? terrainRes.terrain[0].terrain
          : null;

      shardReport.rooms.push({
        name: roomName,
        rcl,
        progress,
        progressTotal,
        ticksToDowngrade,
        safeModeAvailable: controller ? controller.safeModeAvailable || 0 : 0,
        safeModeActive: Boolean(controller && controller.safeMode && shardReport.time && controller.safeMode > shardReport.time),
        energyAvailable,
        energyCapacity,
        storageEnergy: storage && storage.store ? storage.store.energy || 0 : null,
        droppedEnergy: droppedEnergy + tombstoneEnergy,
        economy,
        sources: sources.map(src => ({
          x: src.x,
          y: src.y,
          energy: src.energy || 0,
          capacity: src.energyCapacity || 3000,
          regenIn:
            src.nextRegenerationTime && shardReport.time
              ? Math.max(0, src.nextRegenerationTime - shardReport.time)
              : null
        })),
        mineral: mineral ? { type: mineral.mineralType, amount: mineral.mineralAmount } : null,
        containers: containers.map(cont => ({
          x: cont.x,
          y: cont.y,
          energy: cont.store ? cont.store.energy || 0 : 0,
          hits: cont.hits || 0,
          hitsMax: cont.hitsMax || 250000
        })),
        towers: towers.map(t => ({
          x: t.x,
          y: t.y,
          energy: t.store ? t.store.energy || 0 : 0
        })),
        spawns: spawns.map(s => ({
          name: s.name,
          spawning: s.spawning ? s.spawning.name : null,
          remainingTicks:
            s.spawning && shardReport.time ? Math.max(0, s.spawning.spawnTime - shardReport.time) : null
        })),
        creepsTotal: myCreeps.length,
        roleCounts,
        creeps: creepDetails,
        hostiles: hostiles.length,
        structures: {
          extensions: extensions.length,
          containers: containers.length,
          towers: towers.length,
          roads: roads.length
        },
        constructionSites: sites.map(site => ({
          type: site.structureType,
          x: site.x,
          y: site.y,
          progress: site.progress || 0,
          progressTotal: site.progressTotal || 0
        })),
        _mapLines: showMap ? renderRoomMap(terrainStr, objects, memory, me._id) : null
      });
    }

    report.shards[shard] = shardReport;
  }

  if (asJson) {
    // Strip internal _mapLines before JSON output
    for (const shard of Object.values(report.shards)) {
      for (const r of shard.rooms) {
        delete r._mapLines;
      }
    }
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  console.log("");
  console.log(
    `${c("bold", "VibeScreeps Status")}  ${c("cyan", report.username)}  |  GCL ${report.gclLevel}  |  Branch: ${c("green", report.activeBranch)}`
  );
  console.log(c("dim", "─".repeat(72)));

  if (activeShards.length === 0) {
    console.log(c("yellow", "No owned rooms found on any shard."));
    return;
  }

  for (const shard of activeShards) {
    const s = report.shards[shard];
    const cpuStr = s.cpu
      ? `CPU: ${s.cpu.used.toFixed(2)}/${s.cpu.limit}  Bucket: ${s.cpu.bucket}`
      : `CPU Limit: ${report.cpuLimit}`;
    const tickStr = s.time ? `Tick ${s.time}` : "Tick ?";
    const defconStr = s.defcon > 0 ? c("red", `DEFCON ${s.defcon}`) : c("green", "DEFCON 0");

    console.log(`${c("bold", shard.toUpperCase())}  ${c("dim", tickStr)}  |  ${cpuStr}  |  ${defconStr}`);

    for (const r of s.rooms) {
      console.log("");
      const rclBar = r.progressTotal > 0 ? progressBar(r.progress, r.progressTotal, 18) : "RCL 8 (MAX)";
      const safeStr = r.safeModeActive
        ? c("green", " [SAFE MODE]")
        : c("dim", ` (safeModes:${r.safeModeAvailable})`);
      console.log(`  ${c("bold", c("cyan", r.name))}  RCL ${r.rcl}  ${rclBar}${safeStr}`);

      if (r.progressTotal > 0) {
        const downStr = r.ticksToDowngrade !== null ? `  |  Downgrade in: ${r.ticksToDowngrade.toLocaleString()}t` : "";
        console.log(`    Controller : ${r.progress.toLocaleString()} / ${r.progressTotal.toLocaleString()}${downStr}`);
      }

      const storagePart = r.storageEnergy !== null ? `  |  Storage: ${r.storageEnergy.toLocaleString()}` : "";
      const droppedPart = r.droppedEnergy > 0 ? `  |  Dropped: ${r.droppedEnergy}` : "";
      console.log(`    Energy     : ${r.energyAvailable} / ${r.energyCapacity}${storagePart}${droppedPart}`);

      console.log(
        `    Economy(1h): +${r.economy.harvested} harvested  |  -${r.economy.upgraded} ctrl  |  -${r.economy.construction} build  |  -${r.economy.spawning} spawn`
      );

      const srcLines = r.sources.map(src => {
        const regen = src.regenIn !== null ? ` regen:${src.regenIn}t` : "";
        return `(${src.x},${src.y}) ${src.energy}/${src.capacity}${regen}`;
      });
      const minPart = r.mineral ? `  |  Mineral: ${r.mineral.type} (${r.mineral.amount})` : "";
      console.log(`    Sources    : ${srcLines.join(" | ")}${minPart}`);

      if (r.containers.length > 0) {
        const contLines = r.containers.map(cont => {
          const hpPct = Math.round((cont.hits / cont.hitsMax) * 100);
          return `(${cont.x},${cont.y}) ${cont.energy}/2000 [${hpPct}% HP]`;
        });
        console.log(`    Containers : ${contLines.join(" | ")}`);
      }

      const spawnLines = r.spawns.map(sp => {
        if (!sp.spawning) return `${sp.name}: idle`;
        const eta = sp.remainingTicks !== null ? ` (${sp.remainingTicks}t)` : "";
        return `${sp.name}: spawning ${c("yellow", sp.spawning)}${eta}`;
      });
      console.log(`    Spawns     : ${spawnLines.join(" | ") || "none"}`);

      console.log(
        `    Structures : ext:${r.structures.extensions}  cont:${r.structures.containers}  tower:${r.structures.towers}  road:${r.structures.roads}  sites:${r.constructionSites.length}`
      );

      if (r.constructionSites.length > 0) {
        const siteLines = r.constructionSites.map(site => {
          const pct = site.progressTotal > 0 ? Math.round((site.progress / site.progressTotal) * 100) : 0;
          return `${site.type}@(${site.x},${site.y}) ${pct}%`;
        });
        console.log(`    Sites      : ${siteLines.join(" | ")}`);
      }

      const rolesStr =
        Object.keys(r.roleCounts).length > 0
          ? Object.entries(r.roleCounts)
              .map(([role, count]) => `${role}:${count}`)
              .join(", ")
          : "none";
      console.log(`    Creeps (${r.creepsTotal}) : ${rolesStr}`);

      for (const cr of r.creeps) {
        const ttlStr =
          cr.ttl === null
            ? "ttl:?"
            : cr.ttl < 100
              ? c("red", `ttl:${cr.ttl}`)
              : cr.ttl < 250
                ? c("yellow", `ttl:${cr.ttl}`)
                : `ttl:${cr.ttl}`;
        const stateStr = cr.working ? "work" : "gath";
        console.log(
          `      - ${cr.role.padEnd(9)} ${cr.name.padEnd(28)} (${String(cr.x).padStart(2)},${String(cr.y).padStart(2)})  ${String(cr.energy).padStart(3)}/${String(cr.capacity).padEnd(3)}  ${stateStr}  ${ttlStr}`
        );
      }

      if (r.hostiles > 0) {
        console.log(`    Hostiles   : ${c("red", `${r.hostiles} hostile creep(s) detected!`)}`);
      }

      if (r._mapLines) {
        console.log("");
        console.log(`  ${c("bold", `Live Map (${r.name}):`)}`);
        for (const line of r._mapLines) {
          console.log(line);
        }
      }
    }
    console.log("");
  }
}

main().catch(err => {
  console.error(c("red", `Status check failed: ${err.message}`));
  process.exit(1);
});
