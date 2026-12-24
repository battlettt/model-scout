#!/usr/bin/env node
// Copy the built static site into a target folder and verify every file.
// Usage: node tools/publish_site.mjs <target-folder>
// Does not deploy or push. The lead wires hosting.

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

export const SITE_FILES = [
  "index.html",
  "styles.css",
  "app.js",
  "catalog.json",
  "slowly.js",
  "map-ui.js",
  "map-3d.js",
  "map-worker.js",
  "three.module.min.js"
];

function sha256(file) {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

export function publishSite(targetDir) {
  if (!targetDir) throw new Error("Pass the target folder as the first argument.");
  const dest = path.resolve(targetDir);
  fs.mkdirSync(dest, { recursive: true });
  const report = [];
  for (const name of SITE_FILES) {
    const src = path.join(ROOT, name);
    if (!fs.existsSync(src)) throw new Error("Missing site file: " + name);
    const out = path.join(dest, name);
    fs.copyFileSync(src, out);
    const a = sha256(src);
    const b = sha256(out);
    if (a !== b) throw new Error("Copy mismatch: " + name);
    const st = fs.statSync(out);
    if (st.size !== fs.statSync(src).size) throw new Error("Size mismatch: " + name);
    report.push({ file: name, bytes: st.size, sha256: a });
  }
  const html = fs.readFileSync(path.join(dest, "index.html"), "utf8");
  for (const name of SITE_FILES) {
    if (name === "index.html" || name === "catalog.json") continue;
    if (name === "map-worker.js" || name === "three.module.min.js") continue;
    if (html.indexOf(name) < 0) {
      throw new Error("index.html does not reference " + name);
    }
  }
  const ui = fs.readFileSync(path.join(dest, "map-ui.js"), "utf8");
  if (ui.indexOf("map-worker.js") < 0) throw new Error("map worker is not referenced");
  if (ui.indexOf("three.module.min.js") < 0) throw new Error("three.js is not referenced");
  const catalog = JSON.parse(fs.readFileSync(path.join(dest, "catalog.json"), "utf8"));
  if (!Array.isArray(catalog.models) || !catalog.models.length) throw new Error("catalog.json has no models");
  const embedded = html.match(/<script type="application\/json" id="embedded-catalog">([\s\S]*?)<\/script>/);
  if (!embedded) throw new Error("embedded catalog missing from index.html");
  const parsed = JSON.parse(embedded[1]);
  if (parsed.models.length !== catalog.models.length) {
    throw new Error("embedded catalog count " + parsed.models.length + " != catalog.json " + catalog.models.length);
  }
  return { dest, files: report, models: catalog.models.length };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  try {
    const out = publishSite(process.argv[2]);
    console.log("Published " + out.files.length + " files to " + out.dest + " (" + out.models + " catalog models).");
    out.files.forEach((f) => console.log("  " + f.file + "  " + f.bytes + "  " + f.sha256.slice(0, 12)));
  } catch (err) {
    console.error(err.message || err);
    process.exit(1);
  }
}
