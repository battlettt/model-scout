#!/usr/bin/env node
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { Writable } from "node:stream";
import {
  core,
  REPO_ROOT,
  loadCatalog,
  recommend,
  filterCatalog,
  checkPinnedModels,
  scanPaths,
  estimateMonthlyCost,
  buildSnippet
} from "../lib/engine.mjs";
import { runCli } from "../bin/model-scout.mjs";

const require = createRequire(import.meta.url);
const appDirect = require("../app.js");
const catalogDirect = require("../catalog.json");

let passed = 0;
let failed = 0;
const queue = [];

function section(name) {
  queue.push({ type: "section", name });
}

function test(name, fn) {
  queue.push({ type: "test", name, fn });
}

function makeTempDir(prefix = "model-scout-test-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeFixtureCatalog() {
  const clone = JSON.parse(JSON.stringify(catalogDirect));
  // Mark one model as retired in the past and one as retiring in the future for deterministic check tests.
  const retired = clone.models.find((m) => m.id === "llama-3.3-70b-instruct");
  retired.retires_on = "2026-10-01";
  const retiring = clone.models.find((m) => m.id === "mistral-large-4-0");
  retiring.retires_on = "2027-02-15";
  return clone;
}

function captureCli(argv, extraIo = {}) {
  let out = "";
  let err = "";
  const stdout = new Writable({
    write(chunk, _enc, cb) { out += chunk.toString(); cb(); }
  });
  const stderr = new Writable({
    write(chunk, _enc, cb) { err += chunk.toString(); cb(); }
  });
  return runCli(argv, { stdout, stderr, ...extraIo }).then((code) => ({ code, out, err }));
}

function runSubprocess(scriptPath, args, env = {}) {
  return spawnSync(process.execPath, [scriptPath, ...args], {
    cwd: REPO_ROOT,
    env: { ...process.env, ...env },
    encoding: "utf8",
    timeout: 15000
  });
}

// =========================================================================
// 1. Engine parity between app.js and lib/engine.mjs
// =========================================================================
section("Engine parity (app.js vs lib/engine.mjs)");

test("lib/engine.mjs reuses app.js exports directly without duplicating math", () => {
  assert.strictEqual(core.rankModels, appDirect.rankModels);
  assert.strictEqual(core.robustness, appDirect.robustness);
  assert.strictEqual(core.monthlyCost, appDirect.monthlyCost);
  assert.strictEqual(core.effectivePrices, appDirect.effectivePrices);
  assert.strictEqual(core.codeSnippet, appDirect.codeSnippet);
});

test("recommend matches direct app.js rankModels and 300-rerun robustness across all presets", () => {
  const now = new Date("2026-11-20T00:00:00Z");
  for (const preset of appDirect.PRESETS) {
    const settings = appDirect.presetSettings(preset.id);
    const profile = appDirect.profileFromSettings(settings);
    const expectedRes = appDirect.rankModels(catalogDirect.models, profile, now);
    const expectedRb = appDirect.robustness(expectedRes);

    const actual = recommend({ preset: preset.id, now: "2026-11-20", top: 10 });
    assert.strictEqual(actual.totalRanked, expectedRes.ranked.length, `${preset.id} ranked count`);
    assert.strictEqual(actual.excludedCount, expectedRes.excluded.length, `${preset.id} excluded count`);
    assert.deepStrictEqual(actual.weights, expectedRes.weights, `${preset.id} weights`);
    assert.strictEqual(actual.topPick.id, expectedRes.ranked[0].model.id, `${preset.id} top pick`);
    assert.strictEqual(actual.topPick.score, expectedRes.ranked[0].total, `${preset.id} top score`);

    const expectedCost = appDirect.monthlyCost(
      expectedRes.ranked[0].model,
      profile.inputTokens,
      profile.outputTokens,
      profile
    );
    const roundedExpected = expectedCost === null ? null : Math.round(expectedCost * 10000) / 10000;
    assert.strictEqual(actual.topPick.monthlyCostUsd, roundedExpected, `${preset.id} top cost`);

    assert.strictEqual(actual.confidence.samples, 300, `${preset.id} 300 reruns`);
    assert.strictEqual(
      actual.confidence.topShare,
      Math.round(expectedRb.topShare * 10000) / 10000,
      `${preset.id} robustness topShare`
    );
    assert.strictEqual(actual.confidence.verdict, expectedRb.verdict, `${preset.id} verdict`);
  }
});

test("recommend with requires tools,json,reasoning,zdr,fallback matches direct app.js filtering", () => {
  const now = new Date("2026-11-20T00:00:00Z");
  const settings = {
    ...appDirect.DEFAULT_SETTINGS,
    taskType: "code",
    tools: true,
    json: true,
    reasoning: true,
    zdr: true,
    backupHost: true,
    inputM: 20,
    outputM: 5
  };
  const profile = appDirect.profileFromSettings(settings);
  const expected = appDirect.rankModels(catalogDirect.models, profile, now);
  const actual = recommend({
    taskType: "code",
    requires: "tools,json,reasoning,zdr,fallback",
    inputTokens: 2000,
    outputTokens: 500,
    requestsPerMonth: 10000,
    now: "2026-11-20",
    top: 50
  });

  assert.strictEqual(actual.profile.inputTokens, 20000000);
  assert.strictEqual(actual.profile.outputTokens, 5000000);
  assert.deepStrictEqual(
    actual.shortlist.map((r) => r.id),
    expected.ranked.map((r) => r.model.id)
  );
});

test("estimateMonthlyCost matches app.js effectivePrices non-stacking rules for cache and batch", () => {
  const m = catalogDirect.models.find((x) => x.id === "gpt-6-astra");
  const opts = { inputTokens: 80e6, outputTokens: 10e6, cacheShare: 0.75, useBatch: true };
  const directCost = appDirect.monthlyCost(m, opts.inputTokens, opts.outputTokens, opts);
  const directEff = appDirect.effectivePrices(m, opts);

  const est = estimateMonthlyCost({ model: "openai/gpt-6-astra", ...opts });
  assert.strictEqual(est.breakdown.effectiveMonthlyUsd, Math.round(directCost * 10000) / 10000);
  assert.strictEqual(est.breakdown.batchSkippedBecauseCacheCheaper, Boolean(directEff.batchSkipped));
  assert.strictEqual(est.pricingMode, directEff.batch ? "batch" : directEff.cache ? "cache" : "standard");
  assert.ok(est.breakdown.standardMonthlyUsd > est.breakdown.effectiveMonthlyUsd);
});

test("buildSnippet delegates to app.js codeSnippet with no embedded API key", () => {
  const s1 = buildSnippet("openai/gpt-6.1-sol", { lang: "javascript", fallback: false, requires: "json,zdr" });
  assert.strictEqual(s1.models.length, 1);
  assert.strictEqual(s1.body.model, "openai/gpt-6.1-sol");
  assert.deepStrictEqual(s1.body.response_format, { type: "json_object" });
  assert.deepStrictEqual(s1.body.provider, { zdr: true });
  assert.ok(s1.code.includes("process.env.OPENROUTER_API_KEY"));

  const s2 = buildSnippet("openai/gpt-6.1-sol", { lang: "curl", fallback: true });
  assert.strictEqual(s2.models.length, 3);
  assert.ok(Array.isArray(s2.body.models));
  assert.strictEqual(s2.body.models[0], "openai/gpt-6.1-sol");
  assert.ok(s2.code.includes("$OPENROUTER_API_KEY"));
});

// =========================================================================
// 2. CLI subcommands
// =========================================================================
section("CLI subcommands (bin/model-scout.mjs)");

test("CLI --help and --version exit 0", async () => {
  const h = await captureCli(["--help"]);
  assert.strictEqual(h.code, 0);
  assert.ok(h.out.includes("model-scout recommend"));
  assert.ok(h.out.includes("model-scout check"));

  const v = await captureCli(["--version"]);
  assert.strictEqual(v.code, 0);
  assert.match(v.out.trim(), /^\d+\.\d+\.\d+$/);
});

test("CLI recommend supports task, budget, requires, token volumes, and --json", async () => {
  const res = await captureCli([
    "recommend",
    "--task", "Code review agent calling tools and returning JSON",
    "--budget", "3",
    "--requires", "tools,json,zdr,fallback",
    "--input-tokens", "4000",
    "--output-tokens", "800",
    "--requests-per-month", "25000",
    "--now", "2026-11-20",
    "--json"
  ]);
  assert.strictEqual(res.code, 0, res.err);
  const data = JSON.parse(res.out);
  assert.ok(data.topPick, "expected a top pick");
  assert.strictEqual(data.confidence.samples, 300);
  assert.strictEqual(data.profile.inputTokens, 100000000);
  assert.strictEqual(data.profile.outputTokens, 20000000);
  assert.strictEqual(data.profile.needs.tools, true);
  assert.strictEqual(data.profile.needs.json, true);
  assert.strictEqual(data.profile.zdr, true);
  assert.strictEqual(data.profile.backupHost, true);
  assert.ok(typeof data.topPick.monthlyCostUsd === "number");

  // Also test human-readable output with --preset.
  const human = await captureCli(["recommend", "--preset", "support", "--now", "2026-11-20"]);
  assert.strictEqual(human.code, 0, human.err);
  assert.ok(human.out.includes("Top pick:"));
  assert.ok(human.out.includes("of 300 reruns"));
  assert.ok(!human.out.includes("—"), "no em-dash in CLI output");
});

test("CLI catalog filters by requirements and emits valid JSON and text", async () => {
  const res = await captureCli(["catalog", "--requires", "tools,json,reasoning,zdr,fallback", "--json"]);
  assert.strictEqual(res.code, 0, res.err);
  const data = JSON.parse(res.out);
  assert.ok(data.matchedCount > 0);
  for (const m of data.models) {
    assert.strictEqual(m.capabilities.tools, true);
    assert.strictEqual(m.capabilities.json, true);
    assert.strictEqual(m.capabilities.reasoning, true);
    assert.ok(m.zdrEndpoints > 0);
    assert.ok(m.hostCount >= 2);
  }

  const textRes = await captureCli(["catalog", "--provider", "Anthropic"]);
  assert.strictEqual(textRes.code, 0, textRes.err);
  assert.ok(textRes.out.includes("anthropic/"));
});

test("CLI check scans files, flags retired models, cheaper drop-ins, and honors --fail-on-retired", async () => {
  const tmp = makeTempDir();
  try {
    const fixtureCatPath = path.join(tmp, "fixture-catalog.json");
    fs.writeFileSync(fixtureCatPath, JSON.stringify(makeFixtureCatalog(), null, 2));

    const scanDir = path.join(tmp, "repo");
    fs.mkdirSync(scanDir);
    fs.writeFileSync(
      path.join(scanDir, "config.json"),
      JSON.stringify({
        primary: "openai/gpt-6-astra",
        legacy: "meta-llama/llama-3.3-70b-instruct",
        upcoming: "mistralai/mistral-large-4-0"
      }, null, 2)
    );

    // Without --fail-on-retired: exits 0 even though a retired model is present.
    const r0 = await captureCli([
      "check", scanDir,
      "--catalog", fixtureCatPath,
      "--now", "2026-11-20",
      "--json"
    ], { cwd: scanDir });
    assert.strictEqual(r0.code, 0, r0.err);
    const report = JSON.parse(r0.out);
    assert.strictEqual(report.summary.totalPinnedModels, 3);
    assert.strictEqual(report.summary.totalOccurrences, 3, "openrouter_id should not double-match short id");
    assert.strictEqual(report.summary.retired, 1);
    assert.strictEqual(report.summary.retiring, 1);

    const retiredFinding = report.findings.find((f) => f.id === "llama-3.3-70b-instruct");
    assert.strictEqual(retiredFinding.status, "retired");
    assert.ok(retiredFinding.recommendedReplacements.length > 0);

    const astraFinding = report.findings.find((f) => f.id === "gpt-6-astra");
    assert.ok(astraFinding.cheaperAlternatives.length > 0, "expensive flagship should surface cheaper drop-in");
    assert.ok(astraFinding.cheaperAlternatives[0].savingsPct >= 10);

    // With --fail-on-retired: exits 1.
    const r1 = await captureCli([
      "check", scanDir,
      "--catalog", fixtureCatPath,
      "--now", "2026-11-20",
      "--fail-on-retired"
    ], { cwd: scanDir });
    assert.strictEqual(r1.code, 1);
    assert.ok(r1.out.includes("[RETIRED"));

    // Clean directory with only active model: --fail-on-retired exits 0.
    const cleanFile = path.join(tmp, "clean.js");
    fs.writeFileSync(cleanFile, 'export const MODEL = "openai/gpt-6.1-sol";\n');
    const rClean = await captureCli([
      "check", cleanFile,
      "--catalog", fixtureCatPath,
      "--now", "2026-11-20",
      "--fail-on-retired"
    ], { cwd: tmp });
    assert.strictEqual(rClean.code, 0, rClean.err);

    // --live with stubbed fetch detects price change.
    const stubFetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        data: [
          {
            id: "openai/gpt-6.1-sol",
            pricing: { prompt: "0.000001", completion: "0.000005" },
            context_length: 400000
          }
        ]
      })
    });
    const rLive = await captureCli([
      "check", cleanFile,
      "--catalog", fixtureCatPath,
      "--now", "2026-11-20",
      "--live",
      "--json"
    ], { cwd: tmp, fetchFn: stubFetch });
    assert.strictEqual(rLive.code, 0, rLive.err);
    const liveReport = JSON.parse(rLive.out);
    assert.strictEqual(liveReport.livePricingChecked, true);
    assert.strictEqual(liveReport.summary.priceChanged, 1);
    assert.strictEqual(liveReport.findings[0].status, "price_changed");
    assert.strictEqual(liveReport.findings[0].priceChange.afterInputPerMtok, 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("CLI snippet prints curl, python, javascript snippets with and without --fallback", async () => {
  const rCurl = await captureCli(["snippet", "anthropic/claude-sonnet-5.5", "--fallback"]);
  assert.strictEqual(rCurl.code, 0, rCurl.err);
  assert.ok(rCurl.out.includes("curl https://openrouter.ai/api/v1/chat/completions"));
  assert.ok(rCurl.out.includes('"models"'));
  assert.ok(rCurl.out.includes("anthropic/claude-sonnet-5.5"));

  const rPy = await captureCli(["snippet", "claude-sonnet-5.5", "--lang", "python", "--json"]);
  assert.strictEqual(rPy.code, 0, rPy.err);
  const pyData = JSON.parse(rPy.out);
  assert.strictEqual(pyData.lang, "python");
  assert.strictEqual(pyData.models.length, 1);
  assert.ok(pyData.code.includes("urllib.request"));

  const rBad = await captureCli(["snippet", "nonexistent-model-xyz"]);
  assert.strictEqual(rBad.code, 2);
  assert.ok(rBad.err.includes("not found"));
});

test("CLI map prints a territory map, border distance, and can write SVG", async () => {
  const tmp = makeTempDir();
  const svgPath = path.join(tmp, "survey.svg");
  const plain = await captureCli(["map", "--preset", "support", "--now", "2026-11-20", "--no-color", "--res", "10"]);
  assert.strictEqual(plain.code, 0, plain.err);
  assert.ok(plain.out.includes("Quality") || plain.out.includes("Cost"));
  assert.ok(/border/i.test(plain.out));
  const scout = await captureCli(["scout", "map", "--preset", "bulk", "--json", "--res", "8", "--svg", svgPath, "--now", "2026-11-20"]);
  assert.strictEqual(scout.code, 0, scout.err);
  const data = JSON.parse(scout.out);
  assert.ok(data.winners && Object.keys(data.winners).length >= 1);
  assert.ok(data.borderDistance);
  assert.ok(fs.existsSync(svgPath));
  assert.ok(fs.readFileSync(svgPath, "utf8").includes("<svg"));
});

test("recommend JSON includes distance to nearest border", async () => {
  const res = await captureCli(["recommend", "--preset", "coding-agent", "--json", "--now", "2026-11-20"]);
  assert.strictEqual(res.code, 0, res.err);
  const data = JSON.parse(res.out);
  assert.ok(data.borderDistance);
  assert.ok(typeof data.borderDistance.summary === "string");
});

test("publish_site copies and verifies the site files", async () => {
  const { publishSite, SITE_FILES } = await import("../tools/publish_site.mjs");
  const tmp = makeTempDir();
  const out = publishSite(tmp);
  assert.strictEqual(out.files.length, SITE_FILES.length);
  SITE_FILES.forEach((f) => assert.ok(fs.existsSync(path.join(tmp, f)), f));
  assert.strictEqual(out.models, catalogDirect.models.length);
});

test("CLI rejects unknown commands and unknown options with exit code 2", async () => {
  const u1 = await captureCli(["bogus-cmd"]);
  assert.strictEqual(u1.code, 2);
  const u2 = await captureCli(["catalog", "--not-a-real-flag"]);
  assert.strictEqual(u2.code, 2);
});

// =========================================================================
// 3. Live MCP stdio JSON-RPC 2.0 round-trip
// =========================================================================
section("MCP stdio JSON-RPC 2.0 server (bin/model-scout-mcp.mjs)");

function startMcpProcess(args = []) {
  const child = spawn(process.execPath, [path.join(REPO_ROOT, "bin/model-scout-mcp.mjs"), ...args], {
    cwd: REPO_ROOT,
    stdio: ["pipe", "pipe", "pipe"]
  });

  let stdoutBuf = "";
  let stderrText = "";
  const pendingLines = [];
  const waiters = [];

  child.stdout.on("data", (chunk) => {
    stdoutBuf += chunk.toString("utf8");
    let idx;
    while ((idx = stdoutBuf.indexOf("\n")) >= 0) {
      const line = stdoutBuf.slice(0, idx).trim();
      stdoutBuf = stdoutBuf.slice(idx + 1);
      if (!line) continue;
      if (waiters.length) {
        waiters.shift()(JSON.parse(line));
      } else {
        pendingLines.push(JSON.parse(line));
      }
    }
  });
  child.stderr.on("data", (chunk) => { stderrText += chunk.toString("utf8"); });

  function nextMessage(timeoutMs = 5000) {
    if (pendingLines.length) return Promise.resolve(pendingLines.shift());
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Timed out waiting for MCP response. stderr=${stderrText}`)), timeoutMs);
      waiters.push((msg) => { clearTimeout(timer); resolve(msg); });
    });
  }

  function send(msg) {
    child.stdin.write(JSON.stringify(msg) + "\n");
  }

  async function request(id, method, params = {}) {
    send({ jsonrpc: "2.0", id, method, params });
    const res = await nextMessage();
    assert.strictEqual(res.jsonrpc, "2.0");
    assert.strictEqual(res.id, id);
    return res;
  }

  async function close() {
    child.stdin.end();
    await new Promise((resolve) => child.once("close", resolve));
  }

  return { child, send, request, nextMessage, close, getStderr: () => stderrText };
}

test("Live MCP stdio round-trip: initialize -> notifications/initialized -> tools/list -> tools/call (all 4 tools)", async () => {
  const tmp = makeTempDir();
  const fixtureCatPath = path.join(tmp, "mcp-catalog.json");
  fs.writeFileSync(fixtureCatPath, JSON.stringify(makeFixtureCatalog(), null, 2));

  const mcp = startMcpProcess(["--catalog", fixtureCatPath]);
  try {
    // 1. initialize
    const init = await mcp.request(1, "initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "test-client", version: "1.0.0" }
    });
    assert.strictEqual(init.result.protocolVersion, "2024-11-05");
    assert.strictEqual(init.result.serverInfo.name, "model-scout");
    assert.ok(init.result.capabilities.tools);

    // 2. notifications/initialized (must produce no response)
    mcp.send({ jsonrpc: "2.0", method: "notifications/initialized" });

    // 3. tools/list
    const listed = await mcp.request(2, "tools/list", {});
    const toolNames = listed.result.tools.map((t) => t.name).sort();
    assert.deepStrictEqual(toolNames, [
      "check_pinned_models",
      "estimate_monthly_cost",
      "list_models",
      "recommend_model"
    ]);
    for (const t of listed.result.tools) {
      assert.strictEqual(t.inputSchema.type, "object");
      assert.ok(t.description.length > 10);
    }

    // 4a. tools/call: recommend_model
    const rec = await mcp.request(3, "tools/call", {
      name: "recommend_model",
      arguments: {
        preset: "coding-agent",
        requires: ["tools", "json"],
        now: "2026-11-20",
        top: 3
      }
    });
    assert.strictEqual(rec.result.isError, false);
    const recData = JSON.parse(rec.result.content[0].text);
    assert.strictEqual(recData.shortlist.length, 3);
    assert.strictEqual(recData.confidence.samples, 300);
    assert.ok(recData.topPick.monthlyCostUsd > 0);

    // 4b. tools/call: list_models
    const modelsRes = await mcp.request(4, "tools/call", {
      name: "list_models",
      arguments: { requires: ["tools", "zdr", "fallback"] }
    });
    assert.strictEqual(modelsRes.result.isError, false);
    const modelsData = JSON.parse(modelsRes.result.content[0].text);
    assert.ok(modelsData.matchedCount > 0);
    assert.ok(modelsData.models.every((m) => m.capabilities.tools && m.zdrEndpoints > 0 && m.hostCount >= 2));

    // 4c. tools/call: check_pinned_models
    const chk = await mcp.request(5, "tools/call", {
      name: "check_pinned_models",
      arguments: {
        models: ["meta-llama/llama-3.3-70b-instruct", "openai/gpt-6-astra", "unknown/does-not-exist"],
        now: "2026-11-20"
      }
    });
    assert.strictEqual(chk.result.isError, false);
    const chkData = JSON.parse(chk.result.content[0].text);
    assert.strictEqual(chkData.summary.retired, 1);
    assert.strictEqual(chkData.summary.unknown, 1);
    assert.strictEqual(chkData.findings.find((f) => f.id === "llama-3.3-70b-instruct").status, "retired");
    assert.ok(chkData.findings.find((f) => f.id === "gpt-6-astra").cheaperAlternatives.length > 0);

    // 4d. tools/call: estimate_monthly_cost
    const cost = await mcp.request(6, "tools/call", {
      name: "estimate_monthly_cost",
      arguments: {
        model: "openai/gpt-6-astra",
        inputTokens: 2000,
        outputTokens: 500,
        requestsPerMonth: 10000,
        cacheShare: 0.5,
        useBatch: true
      }
    });
    assert.strictEqual(cost.result.isError, false);
    const costData = JSON.parse(cost.result.content[0].text);
    assert.strictEqual(costData.volume.inputTokens, 20000000);
    assert.strictEqual(costData.volume.outputTokens, 5000000);
    assert.ok(costData.breakdown.batchAvailable);
    assert.ok(costData.breakdown.effectiveMonthlyUsd < costData.breakdown.standardMonthlyUsd);

    // 5. Unknown method returns JSON-RPC -32601
    const unk = await mcp.request(7, "nonexistent/method", {});
    assert.strictEqual(unk.error.code, -32601);

    // 6. Unknown tool returns JSON-RPC -32602
    const badTool = await mcp.request(8, "tools/call", { name: "no_such_tool", arguments: {} });
    assert.strictEqual(badTool.error.code, -32602);

    assert.strictEqual(mcp.getStderr(), "", "MCP server should not pollute stderr during normal operation");
  } finally {
    await mcp.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("MCP stdio server also supports Content-Length header framing", async () => {
  const child = spawn(process.execPath, [path.join(REPO_ROOT, "bin/model-scout-mcp.mjs")], {
    cwd: REPO_ROOT,
    stdio: ["pipe", "pipe", "pipe"]
  });

  const payload = JSON.stringify({
    jsonrpc: "2.0",
    id: 42,
    method: "initialize",
    params: { protocolVersion: "2024-11-05" }
  });
  const framed = `Content-Length: ${Buffer.byteLength(payload, "utf8")}\r\n\r\n${payload}`;

  const output = await new Promise((resolve, reject) => {
    let raw = "";
    const timer = setTimeout(() => reject(new Error("Timed out waiting for Content-Length response")), 5000);
    child.stdout.on("data", (chunk) => {
      raw += chunk.toString("utf8");
      if (raw.includes("\r\n\r\n")) {
        const sep = raw.indexOf("\r\n\r\n");
        const m = raw.slice(0, sep).match(/Content-Length:\s*(\d+)/i);
        if (m && Buffer.byteLength(raw.slice(sep + 4), "utf8") >= Number(m[1])) {
          clearTimeout(timer);
          resolve(raw);
        }
      }
    });
    child.stdin.write(framed);
  });

  child.stdin.end();
  await new Promise((resolve) => child.once("close", resolve));

  const sep = output.indexOf("\r\n\r\n");
  assert.ok(sep > 0);
  const parsed = JSON.parse(output.slice(sep + 4));
  assert.strictEqual(parsed.id, 42);
  assert.strictEqual(parsed.result.serverInfo.name, "model-scout");
});

// =========================================================================
// 4. GitHub Action (action.yml + bin/action-run.mjs)
// =========================================================================
section("GitHub Action (action.yml + bin/action-run.mjs)");

test("action.yml is a valid composite action wiring bin/action-run.mjs and expected inputs/outputs", () => {
  const yml = fs.readFileSync(path.join(REPO_ROOT, "action.yml"), "utf8");
  assert.ok(yml.includes('using: "composite"') || yml.includes("using: composite"));
  assert.ok(yml.includes("bin/action-run.mjs"));
  assert.ok(yml.includes("fail-on-retired:"));
  assert.ok(yml.includes("retired-count:"));
  assert.ok(yml.includes("report-json:"));
  assert.ok(!yml.includes("—"), "no em-dash in action.yml");
});

test("GitHub Action script writes Markdown summary, GITHUB_OUTPUT, and fails on retired models", () => {
  const tmp = makeTempDir();
  try {
    const fixtureCatPath = path.join(tmp, "fixture-catalog.json");
    fs.writeFileSync(fixtureCatPath, JSON.stringify(makeFixtureCatalog(), null, 2));

    const targetDir = path.join(tmp, "app");
    fs.mkdirSync(targetDir);
    fs.writeFileSync(path.join(targetDir, "llm.ts"), 'const model = "meta-llama/llama-3.3-70b-instruct";\n');

    const summaryFile = path.join(tmp, "summary.md");
    const outputFile = path.join(tmp, "outputs.txt");

    // Case 1: fail-on-retired=true -> exits 1 and writes summary + outputs
    const failRun = runSubprocess(path.join(REPO_ROOT, "bin/action-run.mjs"), [], {
      INPUT_PATH: targetDir,
      INPUT_FAIL_ON_RETIRED: "true",
      INPUT_CATALOG: fixtureCatPath,
      INPUT_NOW: "2026-11-20",
      GITHUB_STEP_SUMMARY: summaryFile,
      GITHUB_OUTPUT: outputFile
    });
    assert.strictEqual(failRun.status, 1, `expected exit 1, got ${failRun.status}: ${failRun.stderr}`);
    const summaryText = fs.readFileSync(summaryFile, "utf8");
    assert.ok(summaryText.includes("## Model Scout Check"));
    assert.ok(summaryText.includes("RETIRED"));
    assert.ok(summaryText.includes("llama-3.3-70b-instruct"));
    const outText = fs.readFileSync(outputFile, "utf8");
    assert.ok(outText.includes("retired_count=1"));
    assert.ok(outText.includes("total_found=1"));
    assert.ok(outText.includes("report_json="));

    // Case 2: fail-on-retired=false -> exits 0 even with retired model
    const allowRun = runSubprocess(path.join(REPO_ROOT, "bin/action-run.mjs"), [], {
      INPUT_PATH: targetDir,
      INPUT_FAIL_ON_RETIRED: "false",
      INPUT_CATALOG: fixtureCatPath,
      INPUT_NOW: "2026-11-20"
    });
    assert.strictEqual(allowRun.status, 0, allowRun.stderr);

    // Case 3: clean active model with fail-on-retired=true -> exits 0
    const cleanDir = path.join(tmp, "clean");
    fs.mkdirSync(cleanDir);
    fs.writeFileSync(path.join(cleanDir, "config.yaml"), "model: openai/gpt-6.1-sol\n");
    const okRun = runSubprocess(path.join(REPO_ROOT, "bin/action-run.mjs"), [], {
      INPUT_PATH: cleanDir,
      INPUT_FAIL_ON_RETIRED: "true",
      INPUT_CATALOG: fixtureCatPath,
      INPUT_NOW: "2026-11-20"
    });
    assert.strictEqual(okRun.status, 0, okRun.stderr);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// =========================================================================
// 5. Packaging & documentation invariants
// =========================================================================
section("Packaging and documentation invariants");

test("package.json registers bin entries, has zero external dependencies, and is not private", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "package.json"), "utf8"));
  assert.notStrictEqual(pkg.private, true);
  assert.strictEqual(pkg.bin["model-scout"], "./bin/model-scout.mjs");
  assert.strictEqual(pkg.bin["model-scout-mcp"], "./bin/model-scout-mcp.mjs");
  assert.strictEqual(Object.keys(pkg.dependencies || {}).length, 0);
});

test("README.md documents CLI, MCP setup, GitHub Action, and has no em-dashes", () => {
  const readme = fs.readFileSync(path.join(REPO_ROOT, "README.md"), "utf8");
  assert.ok(readme.includes("npx github:battlettt/model-scout"));
  assert.ok(readme.includes("model-scout-mcp"));
  assert.ok(readme.includes("Claude Code"));
  assert.ok(readme.includes("Cursor"));
  assert.ok(readme.includes("action.yml") || readme.includes("battlettt/model-scout@main"));
  assert.ok(!readme.includes("—"), "README.md must not contain em-dashes");
});

// Run all tests sequentially
(async () => {
  for (const item of queue) {
    if (item.type === "section") {
      console.log("\n" + item.name);
      continue;
    }
    try {
      await item.fn();
      console.log("  ok  ", item.name);
      passed++;
    } catch (err) {
      console.error("  FAIL", item.name);
      console.error("      ", err && err.stack ? err.stack : err);
      failed++;
    }
  }
  console.log(`\n${passed} passed, ${failed} failed, ${passed + failed} total`);
  if (failed > 0) process.exitCode = 1;
})();
