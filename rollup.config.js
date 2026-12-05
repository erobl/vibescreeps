"use strict";

import clear from "rollup-plugin-clear";
import resolve from "@rollup/plugin-node-resolve";
import commonjs from "@rollup/plugin-commonjs";
import typescript from "rollup-plugin-typescript2";
import screeps from "rollup-plugin-screeps";
import fs from "fs";

const DEFAULT_DESTS = {
  main: { protocol: "https", hostname: "screeps.com", port: 443, path: "/", branch: "main" },
  sim: { protocol: "https", hostname: "screeps.com", port: 443, path: "/", branch: "sim" },
  season: { protocol: "https", hostname: "screeps.com", port: 443, path: "/season", branch: "main" }
};

let cfg;
const dest = process.env.DEST;
if (!dest) {
  console.log("No destination specified - code will be compiled but not uploaded");
} else if (fs.existsSync("./screeps.json") && require("./screeps.json")[dest] != null) {
  cfg = { ...require("./screeps.json")[dest] };
  if (process.env.SCREEPS_TOKEN) {
    cfg.token = process.env.SCREEPS_TOKEN;
  }
} else if (process.env.SCREEPS_TOKEN && DEFAULT_DESTS[dest]) {
  cfg = { ...DEFAULT_DESTS[dest], token: process.env.SCREEPS_TOKEN };
} else {
  throw new Error("Invalid upload destination (configure screeps.json or set SCREEPS_TOKEN)");
}

export default {
  input: "src/main.ts",
  output: {
    file: "dist/main.js",
    format: "cjs",
    sourcemap: true
  },

  plugins: [
    clear({ targets: ["dist"] }),
    resolve({ rootDir: "src" }),
    commonjs(),
    typescript({ tsconfig: "./tsconfig.json", include: ["**/*.ts", "**/*.tsx"] }),
    screeps({ config: cfg, dryRun: cfg == null })
  ]
};
