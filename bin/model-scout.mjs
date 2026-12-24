#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  core,
  REPO_ROOT,
  loadCatalog,
  recommend,
  filterCatalog,
  scanPaths,
  buildSnippet,
  buildProfile,
  resolveNow,
  fetchLiveOpenRouterData,
  formatCheckMarkdown
} from "../lib/engine.mjs";

const PKG = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "package.json"), "utf8"));

const USAGE = `model-scout v${PKG.version}
Zero-dependency LLM recommender, cost estimator, pinned-model auditor, and snippet builder.

Usage:
  model-scout recommend [options]
  model-scout catalog [options]
  model-scout check [file-or-dir...] [options]
  model-scout snippet <model-id> [options]
  model-scout map [options]
  model-scout scout map [options]

Commands:
  recommend   Rank models for a task with 300-rerun Monte Carlo confidence and monthly cost.
  catalog     List models in the catalog, optionally filtered by requirements.
  check       Scan files/directories for pinned model IDs and audit retirements, price changes, and cheaper drop-ins.
  snippet     Print a ready-to-use OpenRouter request (curl, python, or javascript) with optional fallbacks.
  map         Print the territory map of who wins at each mix of three priorities. Alias: scout map.

Recommend options:
  --task <text>                 Plain-language task description
  --preset <id>                 Preset (${core.PRESETS.map((p) => p.id).join(", ")})
  --task-type <type>            chat, code, rag, vision, embeddings, agentic
  --quality <bar>               basic, good, frontier
  --latency <target>            fast, balanced, any
  --context <tokens>            Longest input in tokens
  --modality <type>             text, image, file, audio, video
  --budget <usd>                Soft budget target in USD per million blended tokens
  --monthly-cap <usd>           Hard monthly spend limit in USD
  --requires <list>             Comma-separated: tools,json,reasoning,zdr,fallback,local
  --local                       Require open-weight models runnable locally
  --input-tokens <n>            Input tokens (monthly total, or per-request with --requests-per-month)
  --output-tokens <n>           Output tokens (monthly total, or per-request with --requests-per-month)
  --requests-per-month <n>      Monthly request count (multiplies per-request tokens)
  --cache-share <n>             Prompt cache hit share (0 to 0.95, or 0 to 95)
  --batch                       Use batch API pricing where lower
  --top <n>                     Number of ranked models to show (default: 5)
  --json                        Emit machine-readable JSON

Catalog options:
  --requires <list>             Filter by: tools,json,reasoning,zdr,fallback,local
  --provider <name>             Filter by provider name
  --task <type>                 Filter by task fit
  --kind <kind>                 generation or embedding
  --modality <type>             Filter by input modality
  --json                        Emit machine-readable JSON

Check options:
  --fail-on-retired             Exit with status 1 if any pinned model is retired
  --fail-on-retiring            Exit with status 1 if any pinned model is retired or scheduled to retire
  --live                        Compare snapshot prices against live OpenRouter pricing
  --markdown                    Emit a Markdown summary table (great for CI summaries)
  --json                        Emit machine-readable JSON

Snippet options:
  --fallback                    Include up to 2 ranked OpenRouter fallback models
  --lang <lang>                 curl (default), python, or javascript
  --requires <list>             Apply snippet requirements (e.g. json,zdr,tools)
  --json                        Emit machine-readable JSON

Map options:
  --preset <id>                 Same profile flags as recommend
  --axes <a,b,c>                Three factors: cost, quality, latency, context, privacy
  --res <n>                     Grid resolution, 8 to 64 (default 24)
  --svg <path>                  Write an SVG of the map
  --no-color                    Plain glyphs, no ANSI colour
  --json                        Emit the grid summary as JSON

Global options:
  --catalog <path>              Use an alternate catalog JSON file
  --now <YYYY-MM-DD>            Override current date for deterministic checks
  -h, --help                    Show help
  -v, --version                 Show version
`;

const VALUE_FLAGS = new Set([
  "task", "preset", "task-type", "quality", "latency", "context", "modality",
  "budget", "monthly-cap", "requires", "input-tokens", "output-tokens",
  "requests-per-month", "cache-share", "top", "provider", "kind", "lang",
  "catalog", "now", "axes", "res", "svg"
]);

const BOOL_FLAGS = new Set([
  "json", "local", "batch", "fallback", "no-fallback",
  "fail-on-retired", "fail-on-retiring", "live", "markdown",
  "help", "version", "no-color"
]);

export function parseArgv(argv) {
  const positionals = [];
  const flags = {};

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--") {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (arg === "-h") {
      flags.help = true;
      continue;
    }
    if (arg === "-v") {
      flags.version = true;
      continue;
    }
    if (arg.startsWith("--")) {
      const eq = arg.indexOf("=");
      const rawKey = eq >= 0 ? arg.slice(2, eq) : arg.slice(2);
      if (BOOL_FLAGS.has(rawKey)) {
        if (eq >= 0) {
          const val = arg.slice(eq + 1).toLowerCase();
          flags[rawKey] = val !== "false" && val !== "0";
        } else {
          flags[rawKey] = true;
        }
        continue;
      }
      if (VALUE_FLAGS.has(rawKey)) {
        let val;
        if (eq >= 0) {
          val = arg.slice(eq + 1);
        } else {
          if (i + 1 >= argv.length) {
            throw new Error(`Option --${rawKey} requires a value.`);
          }
          val = argv[++i];
        }
        if (rawKey === "requires" && flags.requires) {
          flags.requires = `${flags.requires},${val}`;
        } else {
          flags[rawKey] = val;
        }
        continue;
      }
      throw new Error(`Unknown option: --${rawKey}`);
    }
    if (arg.startsWith("-") && arg.length > 1) {
      throw new Error(`Unknown option: ${arg}`);
    }
    positionals.push(arg);
  }

  return { command: positionals[0] || null, args: positionals.slice(1), flags };
}

function fmtUsd(v) {
  if (v === null || v === undefined) return "unknown";
  return core.fmtMoney(v);
}

function formatRecommendText(out) {
  const lines = [];
  const headerBits = [];
  if (out.preset) headerBits.push(`preset=${out.preset}`);
  if (out.task) headerBits.push(`task="${out.task}"`);
  lines.push(`Model Scout Recommendation${headerBits.length ? " (" + headerBits.join(", ") + ")" : ""}`);
  lines.push(
    `Profile: ${out.profile.taskType} | quality=${out.profile.quality} | latency=${out.profile.latency} | context=${core.fmtTokens(out.profile.contextNeed)}` +
    ` | volume=${Math.round((out.profile.inputTokens / 1e6) * 100) / 100}M in / ${Math.round((out.profile.outputTokens / 1e6) * 100) / 100}M out`
  );

  if (out.suggestedFromTask.length) {
    lines.push(`Inferred from task: ${out.suggestedFromTask.join("; ")}`);
  }

  if (!out.topPick) {
    lines.push("");
    lines.push("No catalog models satisfy all hard constraints.");
    if (out.exclusionSummary.length) {
      lines.push("Exclusions: " + out.exclusionSummary.map((e) => `${e.count} ${e.label}`).join(", "));
    }
    return lines.join("\n") + "\n";
  }

  const top = out.topPick;
  lines.push("");
  lines.push(`Top pick: ${top.model} (${top.openrouterId || top.id})  [score ${top.score}/100, est. ${fmtUsd(top.monthlyCostUsd)}/mo]`);
  if (out.confidence) {
    lines.push(
      `Confidence: taken first in ${out.confidence.topWins} of ${out.confidence.samples} reruns (${Math.round(out.confidence.topShare * 100)}%, verdict: ${out.confidence.verdict})`
    );
  }
  if (top.why) lines.push(`Why: ${top.why}`);
  if (top.tradeoffs) lines.push(`Trade-offs: ${top.tradeoffs}`);
  if (out.cheaperAlternative) {
    const a = out.cheaperAlternative;
    lines.push(
      `Cheaper within 5 pts: ${a.model} (${a.openrouterId || a.id}) at ${fmtUsd(a.monthlyCostUsd)}/mo (saves ${fmtUsd(a.savingsUsd)}/mo, ${a.savingsPct}%, -${a.scoreGap} pts)`
    );
  }

  lines.push("");
  lines.push("Shortlist:");
  for (const r of out.shortlist) {
    const idCol = (r.openrouterId || r.id).padEnd(34);
    const scoreCol = `${String(r.score).padStart(5)}/100`;
    const costCol = `${fmtUsd(r.monthlyCostUsd).padStart(10)}/mo`;
    const ctxCol = core.fmtTokens(r.contextWindow).padStart(6);
    const caps = r.capabilities
      ? Object.entries(r.capabilities).filter(([, v]) => v).map(([k]) => k).join(",")
      : "n/a";
    lines.push(`  #${r.rank}  ${idCol}  ${scoreCol}  ${costCol}  ctx ${ctxCol}  [${caps}]`);
  }

  if (out.tippingPoints && out.tippingPoints.summary) {
    lines.push("");
    lines.push(`Tipping point: ${out.tippingPoints.summary}`);
  }
  if (out.borderDistance && out.borderDistance.summary) {
    lines.push(`Distance to nearest border: ${out.borderDistance.summary}`);
  }

  lines.push("");
  lines.push(`Catalog date: ${out.catalogDate || "unknown"} | Ranked: ${out.totalRanked} | Excluded: ${out.excludedCount}`);
  return lines.join("\n") + "\n";
}

function formatCatalogText(out) {
  const lines = [
    `Model Scout Catalog (${out.matchedCount} of ${out.totalInCatalog} models, date ${out.catalogDate || "unknown"})`,
    ""
  ];
  for (const m of out.models) {
    const idCol = (m.openrouterId || m.id).padEnd(36);
    const price = m.inputPricePerMtok != null && m.outputPricePerMtok != null
      ? `$${m.inputPricePerMtok}/$${m.outputPricePerMtok}`.padStart(14)
      : "unverified".padStart(14);
    const ctx = core.fmtTokens(m.contextWindow).padStart(6);
    const tier = m.qualityTier != null ? `Q${m.qualityTier}` : "Q-";
    const caps = m.capabilities
      ? Object.entries(m.capabilities).filter(([, v]) => v).map(([k]) => k).join(",")
      : "";
    const zdr = m.zdrEndpoints > 0 ? "zdr" : "";
    const hosts = m.hostCount != null && m.hostCount >= 2 ? `hosts:${m.hostCount}` : "";
    const tags = [caps, zdr, hosts, m.openWeights ? "local" : ""].filter(Boolean).join(" ");
    lines.push(`  ${idCol}  ${price}  ctx ${ctx}  ${tier}  ${tags}`);
  }
  return lines.join("\n") + "\n";
}

function formatCheckText(report) {
  const s = report.summary;
  const lines = [
    `Model Scout Check (${report.scannedFiles} files scanned, catalog ${report.catalogDate || "unknown"})`,
    `Pinned catalog models: ${s.totalPinnedModels} (${s.totalOccurrences} occurrences) | retired: ${s.retired} | retiring: ${s.retiring} | price changes: ${s.priceChanged} | cheaper drop-ins: ${s.withCheaperAlternatives}`
  ];

  if (!report.findings.length) {
    lines.push("No catalog model IDs found.");
    return lines.join("\n") + "\n";
  }

  lines.push("");
  for (const f of report.findings) {
    const tag = f.status.toUpperCase().padEnd(13);
    const name = f.openrouterId || f.id;
    const locs = f.occurrences.slice(0, 3).map((o) => `${o.file}:${o.line}`).join(", ") +
      (f.occurrences.length > 3 ? ` (+${f.occurrences.length - 3} more)` : "");
    lines.push(`[${tag}] ${name}  (${locs})`);
    if (f.retirement) lines.push(`    ! ${f.retirement.text}`);
    if (f.priceChange) {
      lines.push(
        `    ! Live price changed: $${f.priceChange.beforeInputPerMtok}/$${f.priceChange.beforeOutputPerMtok} -> $${f.priceChange.afterInputPerMtok}/$${f.priceChange.afterOutputPerMtok}`
      );
    }
    if (f.stale) lines.push(`    ! ${f.stale}`);
    if (f.recommendedReplacements && f.recommendedReplacements.length) {
      const repl = f.recommendedReplacements.map((r) => `${r.model} (${r.openrouterId || r.id})`).join(", ");
      lines.push(`    -> Recommended replacement: ${repl}`);
    } else if (f.cheaperAlternatives && f.cheaperAlternatives.length) {
      const alt = f.cheaperAlternatives[0];
      lines.push(
        `    -> Cheaper drop-in: ${alt.model} (${alt.openrouterId || alt.id}, $${alt.inputPricePerMtok}/$${alt.outputPricePerMtok} per 1M, saves ${alt.savingsPct}%)`
      );
    }
  }
  return lines.join("\n") + "\n";
}

function formatSnippetText(out) {
  const lines = [
    out.code.trimEnd(),
    "",
    "# Notes:"
  ];
  for (const note of out.notes) {
    lines.push(`# - ${note}`);
  }
  return lines.join("\n") + "\n";
}

export async function runCli(argv, io = {}) {
  const stdout = io.stdout || process.stdout;
  const stderr = io.stderr || process.stderr;
  const fetchFn = io.fetchFn || globalThis.fetch;

  let parsed;
  try {
    parsed = parseArgv(argv);
  } catch (err) {
    stderr.write(`Error: ${err.message}\nRun "model-scout --help" for usage.\n`);
    return 2;
  }

  let { command, args, flags } = parsed;
  if (command === "scout" && args[0] === "map") {
    command = "map";
    args = args.slice(1);
  }

  if (flags.version) {
    stdout.write(`${PKG.version}\n`);
    return 0;
  }
  if (flags.help || !command || command === "help") {
    stdout.write(USAGE);
    return 0;
  }

  try {
    const catalog = flags.catalog ? loadCatalog(flags.catalog) : loadCatalog();

    if (command === "recommend") {
      const out = recommend(
        {
          task: flags.task,
          preset: flags.preset,
          taskType: flags["task-type"],
          quality: flags.quality,
          latency: flags.latency,
          contextNeed: flags.context !== undefined ? Number(flags.context) : undefined,
          modality: flags.modality,
          budget: flags.budget !== undefined ? Number(flags.budget) : undefined,
          monthlyCap: flags["monthly-cap"] !== undefined ? Number(flags["monthly-cap"]) : undefined,
          requires: flags.requires,
          localOnly: flags.local ? true : undefined,
          inputTokens: flags["input-tokens"] !== undefined ? Number(flags["input-tokens"]) : undefined,
          outputTokens: flags["output-tokens"] !== undefined ? Number(flags["output-tokens"]) : undefined,
          requestsPerMonth: flags["requests-per-month"] !== undefined ? Number(flags["requests-per-month"]) : undefined,
          cacheShare: flags["cache-share"] !== undefined ? Number(flags["cache-share"]) : undefined,
          useBatch: flags.batch ? true : undefined,
          top: flags.top !== undefined ? Number(flags.top) : 5,
          now: flags.now
        },
        catalog
      );

      if (flags.json) {
        stdout.write(JSON.stringify(out, null, 2) + "\n");
      } else {
        stdout.write(formatRecommendText(out));
      }
      return 0;
    }

    if (command === "catalog") {
      const out = filterCatalog(
        {
          requires: flags.requires,
          provider: flags.provider,
          task: flags.task,
          kind: flags.kind,
          modality: flags.modality,
          now: flags.now
        },
        catalog
      );
      if (flags.json) {
        stdout.write(JSON.stringify(out, null, 2) + "\n");
      } else {
        stdout.write(formatCatalogText(out));
      }
      return 0;
    }

    if (command === "check") {
      const targets = args.length ? args : ["."];
      let liveData = null;
      if (flags.live) {
        try {
          liveData = await fetchLiveOpenRouterData(fetchFn);
        } catch (err) {
          stderr.write(`Warning: could not fetch live OpenRouter pricing (${err.message}); using catalog snapshot.\n`);
        }
      }
      const report = scanPaths(
        targets,
        { now: flags.now, liveData, baseDir: io.cwd || process.cwd() },
        catalog
      );

      if (flags.json) {
        stdout.write(JSON.stringify(report, null, 2) + "\n");
      } else if (flags.markdown) {
        stdout.write(formatCheckMarkdown(report));
      } else {
        stdout.write(formatCheckText(report));
      }

      if (flags["fail-on-retired"] && report.summary.retired > 0) {
        return 1;
      }
      if (flags["fail-on-retiring"] && (report.summary.retired > 0 || report.summary.retiring > 0)) {
        return 1;
      }
      return 0;
    }

    if (command === "map") {
      const { profile } = buildProfile({
        task: flags.task,
        preset: flags.preset,
        taskType: flags["task-type"],
        quality: flags.quality,
        latency: flags.latency,
        contextNeed: flags.context !== undefined ? Number(flags.context) : undefined,
        modality: flags.modality,
        budget: flags.budget !== undefined ? Number(flags.budget) : undefined,
        monthlyCap: flags["monthly-cap"] !== undefined ? Number(flags["monthly-cap"]) : undefined,
        requires: flags.requires,
        localOnly: flags.local ? true : undefined,
        inputTokens: flags["input-tokens"] !== undefined ? Number(flags["input-tokens"]) : undefined,
        outputTokens: flags["output-tokens"] !== undefined ? Number(flags["output-tokens"]) : undefined,
        requestsPerMonth: flags["requests-per-month"] !== undefined ? Number(flags["requests-per-month"]) : undefined,
        cacheShare: flags["cache-share"] !== undefined ? Number(flags["cache-share"]) : undefined,
        useBatch: flags.batch ? true : undefined
      });
      const axes = flags.axes ? String(flags.axes).split(",").map((s) => s.trim()).filter(Boolean) : core.MAP_AXES_DEFAULT;
      const resN = flags.res !== undefined ? Number(flags.res) : 24;
      const now = resolveNow(flags.now);
      const grid = core.territoryGrid(catalog.models, profile, now, { axes, res: resN });
      const weights = core.computeWeights(profile);
      const border = core.borderDistance(grid, weights);
      if (flags.svg) {
        const svg = '<?xml version="1.0" encoding="UTF-8"?>\n' + core.territorySvg(grid).replace("<svg ", '<svg xmlns="http://www.w3.org/2000/svg" ');
        fs.writeFileSync(flags.svg, svg);
      }
      if (flags.json) {
        stdout.write(JSON.stringify({
          axes: grid.axes,
          res: grid.res,
          winners: grid.winners,
          labels: grid.labels,
          borderDistance: border,
          svg: flags.svg || null
        }, null, 2) + "\n");
      } else {
        const useColor = !flags["no-color"] && stdout.isTTY;
        stdout.write(core.territoryAscii(grid, { color: useColor }).text);
        stdout.write(core.borderSentence(border) + "\n");
        if (flags.svg) stdout.write(`Wrote ${flags.svg}\n`);
      }
      return 0;
    }

    if (command === "snippet") {
      const modelId = args[0];
      if (!modelId) {
        throw new Error('Missing <model-id>. Usage: model-scout snippet <model-id> [--fallback] [--lang curl|python|javascript]');
      }
      const out = buildSnippet(
        modelId,
        {
          fallback: Boolean(flags.fallback) && !flags["no-fallback"],
          lang: flags.lang || "curl",
          requires: flags.requires,
          now: flags.now
        },
        catalog
      );
      if (flags.json) {
        stdout.write(JSON.stringify(out, null, 2) + "\n");
      } else {
        stdout.write(formatSnippetText(out));
      }
      return 0;
    }

    stderr.write(`Error: Unknown command "${command}". Run "model-scout --help" for usage.\n`);
    return 2;
  } catch (err) {
    stderr.write(`Error: ${err.message}\n`);
    return 2;
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  runCli(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
