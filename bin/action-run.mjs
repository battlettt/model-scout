#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  loadCatalog,
  scanPaths,
  fetchLiveOpenRouterData,
  formatCheckMarkdown
} from "../lib/engine.mjs";

function parseBool(v, defaultVal) {
  if (v === undefined || v === null || String(v).trim() === "") return defaultVal;
  const s = String(v).trim().toLowerCase();
  return s === "true" || s === "1" || s === "yes";
}

function appendOutput(outputPath, key, value) {
  const str = String(value);
  if (!str.includes("\n")) {
    fs.appendFileSync(outputPath, `${key}=${str}\n`, "utf8");
    return;
  }
  const delimiter = `MODEL_SCOUT_EOF_${Date.now()}_${Math.random().toString(16).slice(2)}`;
  fs.appendFileSync(outputPath, `${key}<<${delimiter}\n${str}\n${delimiter}\n`, "utf8");
}

export async function runAction(env = process.env, io = {}) {
  const stdout = io.stdout || process.stdout;
  const stderr = io.stderr || process.stderr;
  const fetchFn = io.fetchFn || globalThis.fetch;

  const targetPath = (env.INPUT_PATH || ".").trim() || ".";
  const failOnRetired = parseBool(env.INPUT_FAIL_ON_RETIRED, true);
  const failOnRetiring = parseBool(env.INPUT_FAIL_ON_RETIRING, false);
  const live = parseBool(env.INPUT_LIVE, false);
  const catalogPath = (env.INPUT_CATALOG || "").trim() || null;
  const now = (env.INPUT_NOW || "").trim() || undefined;
  const stepSummaryPath = env.GITHUB_STEP_SUMMARY || null;
  const githubOutputPath = env.GITHUB_OUTPUT || null;

  try {
    const catalog = catalogPath ? loadCatalog(catalogPath) : loadCatalog();
    let liveData = null;
    if (live) {
      try {
        liveData = await fetchLiveOpenRouterData(fetchFn);
      } catch (err) {
        stderr.write(`Warning: could not fetch live OpenRouter pricing (${err.message}); using catalog snapshot.\n`);
      }
    }

    const targets = targetPath.split(/\s+/).filter(Boolean);
    const report = scanPaths(targets, { now, liveData, baseDir: io.cwd || process.cwd() }, catalog);
    const markdown = formatCheckMarkdown(report);

    stdout.write(markdown);

    if (stepSummaryPath) {
      fs.appendFileSync(stepSummaryPath, markdown + "\n", "utf8");
    }

    if (githubOutputPath) {
      appendOutput(githubOutputPath, "retired_count", report.summary.retired);
      appendOutput(githubOutputPath, "retiring_count", report.summary.retiring);
      appendOutput(githubOutputPath, "total_found", report.summary.totalOccurrences);
      appendOutput(githubOutputPath, "report_json", JSON.stringify(report));
    }

    if (failOnRetired && report.summary.retired > 0) {
      stderr.write(`Model Scout failed: found ${report.summary.retired} retired pinned model(s).\n`);
      return 1;
    }
    if (failOnRetiring && (report.summary.retired > 0 || report.summary.retiring > 0)) {
      stderr.write(
        `Model Scout failed: found ${report.summary.retired} retired and ${report.summary.retiring} retiring pinned model(s).\n`
      );
      return 1;
    }
    return 0;
  } catch (err) {
    stderr.write(`Model Scout Action error: ${err.message}\n`);
    return 2;
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  runAction(process.env).then((code) => {
    process.exitCode = code;
  });
}
