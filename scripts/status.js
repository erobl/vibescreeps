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

const DEFAULT_DESTS = {
  main: { protocol: "https", hostname: "screeps.com", port: 443, path: "/", branch: "main" },
  sim: { protocol: "https", hostname: "screeps.com", port: 443, path: "/", branch: "sim" },
  season: { protocol: "https", hostname: "screeps.com", port: 443, path: "/season", branch: "main" }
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
  cyan: "\x1b[36m"
};

function c(color, text) {
  return `${COLORS[color]}${text}${COLORS.reset}`;
}

function progressBar(current, total, width = 20) {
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
      const objsRes = await apiGet(
        `/api/game/room-objects?room=${encodeURIComponent(roomName)}&shard=${encodeURIComponent(shard)}`
      );
      const objects = objsRes.objects || [];

      const controller = objects.find(o => o.type === "controller");
      const spawns = objects.filter(o => o.type === "spawn");
      const extensions = objects.filter(o => o.type === "extension");
      const containers = objects.filter(o => o.type === "container");
      const towers = objects.filter(o => o.type === "tower");
      const storage = objects.find(o => o.type === "storage");
      const roads = objects.filter(o => o.type === "road");
      const sites = objects.filter(o => o.type === "constructionSite");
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
      for (const creep of myCreeps) {
        const mem = memory.creeps && memory.creeps[creep.name];
        const role = mem && mem.role ? mem.role : "unknown";
        roleCounts[role] = (roleCounts[role] || 0) + 1;
      }

      const CONTROLLER_LEVELS = {
        1: 200,
        2: 45000,
        3: 135000,
        4: 405000,
        5: 1215000,
        6: 3645000,
        7: 10935000
      };
      const rcl = controller ? controller.level : 0;
      const progress = controller ? controller.progress || 0 : 0;
      const progressTotal =
        controller && controller.progressTotal ? controller.progressTotal : CONTROLLER_LEVELS[rcl] || 0;

      shardReport.rooms.push({
        name: roomName,
        rcl,
        progress,
        progressTotal,
        energyAvailable,
        energyCapacity,
        storageEnergy: storage && storage.store ? storage.store.energy || 0 : null,
        spawns: spawns.map(s => ({
          name: s.name,
          spawning: s.spawning ? s.spawning.name : null,
          remainingTicks:
            s.spawning && shardReport.time ? Math.max(0, s.spawning.spawnTime - shardReport.time) : null
        })),
        creepsTotal: myCreeps.length,
        roleCounts,
        hostiles: hostiles.length,
        structures: {
          extensions: extensions.length,
          containers: containers.length,
          towers: towers.length,
          roads: roads.length
        },
        constructionSites: sites.length
      });
    }

    report.shards[shard] = shardReport;
  }

  if (asJson) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  console.log("");
  console.log(
    `${c("bold", "VibeScreeps Status")}  ${c("cyan", report.username)}  |  GCL ${report.gclLevel}  |  Branch: ${c("green", report.activeBranch)}`
  );
  console.log(c("dim", "─".repeat(64)));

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
      console.log(`  ${c("bold", c("cyan", r.name))}  RCL ${r.rcl}  ${rclBar}`);
      if (r.progressTotal > 0) {
        console.log(`    Controller : ${r.progress.toLocaleString()} / ${r.progressTotal.toLocaleString()}`);
      }

      const storagePart = r.storageEnergy !== null ? `  |  Storage: ${r.storageEnergy.toLocaleString()}` : "";
      console.log(`    Energy     : ${r.energyAvailable} / ${r.energyCapacity}${storagePart}`);

      const rolesStr =
        Object.keys(r.roleCounts).length > 0
          ? Object.entries(r.roleCounts)
              .map(([role, count]) => `${role}:${count}`)
              .join(", ")
          : "none";
      console.log(`    Creeps (${r.creepsTotal}) : ${rolesStr}`);

      const spawnLines = r.spawns.map(sp => {
        if (!sp.spawning) {
          return `${sp.name}: idle`;
        }
        const eta = sp.remainingTicks !== null ? ` (${sp.remainingTicks}t)` : "";
        return `${sp.name}: spawning ${c("yellow", sp.spawning)}${eta}`;
      });
      console.log(`    Spawns     : ${spawnLines.join(" | ") || "none"}`);

      console.log(
        `    Structures : ext:${r.structures.extensions}  cont:${r.structures.containers}  tower:${r.structures.towers}  road:${r.structures.roads}  sites:${r.constructionSites}`
      );

      if (r.hostiles > 0) {
        console.log(`    Hostiles   : ${c("red", `${r.hostiles} hostile creep(s) detected!`)}`);
      }
    }
    console.log("");
  }
}

main().catch(err => {
  console.error(c("red", `Status check failed: ${err.message}`));
  process.exit(1);
});
