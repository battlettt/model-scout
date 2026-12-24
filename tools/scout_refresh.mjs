#!/usr/bin/env node
// Multi-source live refresher for Model Scout (designed to run unattended on R7).
// Pulls public data with zero API keys from:
//   1. OpenRouter public API (/api/v1/models, /api/v1/endpoints/zdr, /api/v1/models/{id}/endpoints)
//   2. Hugging Face Hub public API (https://huggingface.co/api/models) for trending open-weight models & repo metadata
//   3. models.dev public internet registry (https://models.dev/api.json) for direct-provider cross-reference
//
// Usage:
//   node tools/scout_refresh.mjs              (refresh catalog.json + re-embed in index.html)
//   node tools/scout_refresh.mjs --dry-run    (print summary without writing files)

import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, "..");
const S = require(path.join(ROOT, "app.js"));
const { refresh: refreshOpenRouter } = require(path.join(ROOT, "tools", "refresh_catalog.js"));

const UA = "model-scout-r7/2.1 (+https://battlettt.github.io/model-scout/)";
const OR_MODELS_URL = "https://openrouter.ai/api/v1/models";
const OR_ZDR_URL = "https://openrouter.ai/api/v1/endpoints/zdr";
const MODELS_DEV_URL = "https://models.dev/api.json";
const HF_API_BASE = "https://huggingface.co/api/models";
const MIN_HF_RADAR_MODELS = 5;

const MAJOR_OR_PREFIXES = {
  "openai/": "OpenAI",
  "anthropic/": "Anthropic",
  "google/": "Google",
  "x-ai/": "xAI",
  "deepseek/": "DeepSeek",
  "meta-llama/": "Meta",
  "meta/": "Meta",
  "qwen/": "Alibaba",
  "mistralai/": "Mistral",
  "moonshotai/": "Moonshot",
  "z-ai/": "Z.ai",
  "nvidia/": "NVIDIA"
};

// Verified exact-match Hugging Face Hub repos for open-weight models in catalog.json
const KNOWN_HF_REPOS = {
  "gpt-oss-120b": "openai/gpt-oss-120b",
  "gpt-oss-20b": "openai/gpt-oss-20b",
  "gemma-4-31b-it": "google/gemma-4-31b-it",
  "gemma-4-26b-a4b-it": "google/gemma-4-26b-a4b-it",
  "llama-4-maverick": "meta-llama/Llama-4-Maverick-17B-128E-Instruct",
  "llama-4-scout": "meta-llama/Llama-4-Scout-17B-16E-Instruct",
  "llama-3.3-70b-instruct": "meta-llama/Llama-3.3-70B-Instruct",
  "llama-3.1-8b-instruct": "meta-llama/Llama-3.1-8B-Instruct",
  "deepseek-v4.1-flash": "deepseek-ai/DeepSeek-V4.1-Flash",
  "deepseek-v4-pro": "deepseek-ai/DeepSeek-V4-Pro",
  "qwen3-coder-30b-a3b-instruct": "Qwen/Qwen3-Coder-30B-A3B-Instruct",
  "glm-5.4": "zai-org/GLM-5.4",
  "nomic-embed-text-v1.5": "nomic-ai/nomic-embed-text-v1.5"
};

function parseArgs(argv) {
  const out = { dryRun: false, date: new Date().toISOString().slice(0, 10) };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--dry-run") out.dryRun = true;
    else if (argv[i] === "--date") out.date = argv[++i];
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(out.date)) throw new Error("--date must be YYYY-MM-DD");
  return out;
}

async function fetchJson(url, timeoutMs = 18000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      headers: { "User-Agent": UA, Accept: "application/json" },
      signal: ctrl.signal
    });
    if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

async function mapPool(items, concurrency, fn) {
  const results = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const idx = next++;
      try { results[idx] = await fn(items[idx], idx); }
      catch (e) { results[idx] = { __error: e && e.message ? e.message : String(e) }; }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, Math.max(1, items.length)) }, worker));
  return results;
}

export function estimateLocalHardware(paramsB) {
  if (typeof paramsB !== "number" || !Number.isFinite(paramsB) || paramsB <= 0) return "unknown";
  if (paramsB <= 10) return "laptop";
  if (paramsB <= 40) return "workstation";
  if (paramsB <= 140) return "server";
  return "cluster";
}

export function extractLicense(tags, cardData) {
  if (cardData && typeof cardData.license === "string" && cardData.license.trim()) {
    return cardData.license.trim();
  }
  const hit = (tags || []).find(t => typeof t === "string" && t.startsWith("license:"));
  return hit ? hit.slice("license:".length) : "not stated";
}

export function extractParamsB(detail) {
  const total = detail && detail.safetensors && typeof detail.safetensors.total === "number"
    ? detail.safetensors.total
    : null;
  if (total && total > 0) return Math.round((total / 1e9) * 10) / 10;
  const id = String(detail && detail.id || "");
  const m = id.match(/(?:^|[-_/])(\d+(?:\.\d+)?)[bB](?:$|[-_.])/);
  if (m) {
    const v = parseFloat(m[1]);
    if (Number.isFinite(v) && v >= 0.5 && v <= 2000) return v;
  }
  return null;
}

/** Strip volatile timestamps and fast-drifting HF counters to detect meaningful catalog changes. */
export function semanticFingerprint(cat) {
  if (!cat || typeof cat !== "object") return "";
  const models = (cat.models || []).map(m => ({
    id: m.id,
    input_price_per_mtok: m.input_price_per_mtok,
    output_price_per_mtok: m.output_price_per_mtok,
    context_window: m.context_window,
    capabilities: m.capabilities || null,
    input_modalities: m.input_modalities || null,
    cache_read_price_per_mtok: m.cache_read_price_per_mtok ?? null,
    batch_input_price_per_mtok: m.batch_input_price_per_mtok ?? null,
    batch_output_price_per_mtok: m.batch_output_price_per_mtok ?? null,
    max_output_tokens: m.max_output_tokens ?? null,
    retires_on: m.retires_on ?? null,
    listed_on: m.listed_on ?? null,
    zdr: m.zdr || null,
    hosts: m.hosts || null,
    hf_repo: m.huggingface ? m.huggingface.repo_id : null,
    hf_params: m.huggingface ? m.huggingface.params_b : null,
    hf_license: m.huggingface ? m.huggingface.license : null,
    internet_ref: m.internet_ref || null
  }));
  const hfIds = (cat.hf_radar && Array.isArray(cat.hf_radar.models) ? cat.hf_radar.models : []).map(x => x.repo_id);
  const webIds = (cat.internet_radar && Array.isArray(cat.internet_radar.models) ? cat.internet_radar.models : []).map(x => x.openrouter_id);
  return JSON.stringify({ date: cat.catalog_date, models, hfIds, webIds });
}

function buildInternetRadar(catalog, orData, date) {
  const existingOr = new Set(catalog.models.map(m => m.openrouter_id).filter(Boolean));
  const cutoffMs = Date.parse(date + "T00:00:00Z") - 45 * 86400 * 1000;
  const skipPattern = /(lyria|nano-banana|imagen|flux|dall-e|whisper|tts|audio-only|preview-image)/i;
  const rows = [];

  for (const m of orData || []) {
    if (!m || !m.id || m.id.includes(":")) continue;
    const prefix = Object.keys(MAJOR_OR_PREFIXES).find(p => m.id.startsWith(p));
    if (!prefix) continue;
    if (skipPattern.test(m.id) || skipPattern.test(m.name || "")) continue;
    const createdMs = typeof m.created === "number" ? m.created * 1000 : 0;
    if (createdMs < cutoffMs) continue;
    const pin = S.perMillion(m.pricing && m.pricing.prompt);
    const pout = S.perMillion(m.pricing && m.pricing.completion);
    rows.push({
      openrouter_id: m.id,
      name: String(m.name || m.id).replace(/^[^:]{1,22}:\s*/, ""),
      provider: MAJOR_OR_PREFIXES[prefix],
      in_catalog: existingOr.has(m.id),
      listed_on: new Date(createdMs).toISOString().slice(0, 10),
      context_window: typeof m.context_length === "number" ? m.context_length : null,
      input_price_per_mtok: pin,
      output_price_per_mtok: pout,
      url: `https://openrouter.ai/${m.id}`
    });
  }
  rows.sort((a, b) => b.listed_on.localeCompare(a.listed_on) || a.name.localeCompare(b.name));
  return {
    snapshot: date,
    window_days: 45,
    source_name: "OpenRouter public models API (https://openrouter.ai/api/v1/models)",
    models: rows.slice(0, 25)
  };
}

async function fetchHfRadar(orData, date) {
  const pipelines = [
    { tag: "text-generation", limit: 25, label: "Text gen" },
    { tag: "image-text-to-text", limit: 15, label: "Vision" },
    { tag: "feature-extraction", limit: 10, label: "Embeddings" }
  ];

  const orByLower = new Map();
  (orData || []).forEach(m => {
    if (!m || !m.id || m.id.includes(":")) return;
    const tail = m.id.split("/").pop().toLowerCase().replace(/[^a-z0-9]/g, "");
    if (!orByLower.has(tail)) orByLower.set(tail, m.id);
  });

  const seen = new Map();
  let pipelineFailures = 0;
  for (const p of pipelines) {
    try {
      const url = `${HF_API_BASE}?pipeline_tag=${encodeURIComponent(p.tag)}&sort=trendingScore&direction=-1&limit=${p.limit}`;
      const list = await fetchJson(url);
      if (!Array.isArray(list)) { pipelineFailures++; continue; }
      for (const item of list) {
        if (!item || !item.id || item.private || item.disabled) continue;
        if ((item.likes || 0) < 20 && (item.downloads || 0) < 5000) continue;
        if (!seen.has(item.id)) {
          seen.set(item.id, {
            id: item.id,
            pipeline_tag: item.pipeline_tag || p.tag,
            pipeline_label: p.label,
            downloads_30d: item.downloads || 0,
            likes: item.likes || 0,
            trending_score: item.trendingScore || 0,
            gated: !!item.gated,
            tags: item.tags || []
          });
        }
      }
    } catch {
      pipelineFailures++;
    }
  }

  const all = Array.from(seen.values());
  const byPipe = tag => all.filter(x => x.pipeline_tag === tag).sort((a, b) => b.trending_score - a.trending_score || b.likes - a.likes);
  const pickedMap = new Map();
  for (const item of [...byPipe("text-generation").slice(0, 10), ...byPipe("image-text-to-text").slice(0, 5), ...byPipe("feature-extraction").slice(0, 4)]) {
    pickedMap.set(item.id, item);
  }
  const picked = Array.from(pickedMap.values())
    .sort((a, b) => b.trending_score - a.trending_score || b.likes - a.likes)
    .slice(0, 18);

  const details = await mapPool(picked, 4, async item => {
    const d = await fetchJson(`${HF_API_BASE}/${encodeURI(item.id)}`);
    const paramsB = extractParamsB(d);
    const tail = item.id.split("/").pop().toLowerCase().replace(/[^a-z0-9]/g, "");
    const openrouterId = orByLower.get(tail) || null;
    return {
      repo_id: d.id || item.id,
      org: (d.id || item.id).split("/")[0],
      name: (d.id || item.id).split("/").slice(1).join("/"),
      pipeline_tag: item.pipeline_tag,
      pipeline_label: item.pipeline_label,
      params_b: paramsB,
      local_hardware: estimateLocalHardware(paramsB),
      license: extractLicense(d.tags || item.tags, d.cardData),
      downloads_30d: typeof d.downloads === "number" ? d.downloads : item.downloads_30d,
      likes: typeof d.likes === "number" ? d.likes : item.likes,
      trending_score: item.trending_score,
      gated: !!(d.gated ?? item.gated),
      last_modified: typeof d.lastModified === "string" ? d.lastModified.slice(0, 10) : null,
      openrouter_id: openrouterId,
      url: `https://huggingface.co/${d.id || item.id}`
    };
  });

  const valid = details.filter(x => x && !x.__error);
  const failed = details.length - valid.length + pipelineFailures;
  return {
    failed,
    radar: {
      snapshot: date,
      source_name: "Hugging Face Hub public API (https://huggingface.co/api/models)",
      source_url: "https://huggingface.co/models?sort=trending",
      models: valid
    }
  };
}

async function enrichOpenWeightWithHf(catalog, date) {
  // Purge any unmapped stale huggingface fields first so only verified mappings remain
  for (const m of catalog.models) {
    if (!m.open_weights || !KNOWN_HF_REPOS[m.id]) delete m.huggingface;
  }
  const targets = catalog.models.filter(m => m.open_weights && KNOWN_HF_REPOS[m.id]);
  const res = await mapPool(targets, 4, async m => {
    const repo = KNOWN_HF_REPOS[m.id];
    const d = await fetchJson(`${HF_API_BASE}/${encodeURI(repo)}`, 12000);
    const paramsB = extractParamsB(d);
    m.huggingface = {
      repo_id: d.id || repo,
      url: `https://huggingface.co/${d.id || repo}`,
      downloads_30d: typeof d.downloads === "number" ? d.downloads : null,
      likes: typeof d.likes === "number" ? d.likes : null,
      license: extractLicense(d.tags, d.cardData),
      params_b: paramsB,
      last_modified: typeof d.lastModified === "string" ? d.lastModified.slice(0, 10) : null,
      verified_on: date
    };
    if (m.local_hardware === "unknown" && paramsB) {
      m.local_hardware = estimateLocalHardware(paramsB);
    }
    return true;
  });
  const ok = res.filter(x => x === true).length;
  const failed = res.length - ok;
  return { ok, failed };
}

function enrichWithModelsDev(catalog, modelsDevJson) {
  if (!modelsDevJson || typeof modelsDevJson !== "object") return 0;
  const providerAliases = {
    OpenAI: ["openai"],
    Anthropic: ["anthropic"],
    Google: ["google", "google-vertex"],
    xAI: ["xai"],
    DeepSeek: ["deepseek"],
    Mistral: ["mistral"],
    Alibaba: ["alibaba", "alibaba-cn", "qwen"],
    Meta: ["meta", "llama"],
    NVIDIA: ["nvidia"],
    "Z.ai": ["zai", "zhipuai"]
  };
  const norm = s => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  let matched = 0;

  for (const m of catalog.models) {
    const keys = providerAliases[m.provider] || [];
    const want = new Set([norm(m.id), norm(m.model), norm(m.openrouter_id ? m.openrouter_id.split("/").pop() : "")]);
    let hit = null;
    let hitProv = null;
    for (const pk of keys) {
      const prov = modelsDevJson[pk];
      if (!prov || !prov.models || typeof prov.models !== "object") continue;
      for (const [mid, info] of Object.entries(prov.models)) {
        if (want.has(norm(mid)) || want.has(norm(info && info.name))) {
          hit = { mid, info };
          hitProv = pk;
          break;
        }
      }
      if (hit) break;
    }
    if (hit) {
      const cost = hit.info.cost || {};
      m.internet_ref = {
        provider_key: hitProv,
        model_id: hit.mid,
        direct_input_per_mtok: typeof cost.input === "number" ? cost.input : null,
        direct_output_per_mtok: typeof cost.output === "number" ? cost.output : null,
        release_date: hit.info.release_date || null,
        knowledge_cutoff: hit.info.knowledge || null,
        source_url: "https://models.dev"
      };
      matched++;
    }
  }
  return matched;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const catalogPath = path.join(ROOT, "catalog.json");
  const prevCatalog = JSON.parse(fs.readFileSync(catalogPath, "utf8"));
  const prevFp = semanticFingerprint(prevCatalog);
  const sourcesStatus = [];

  // 1. OpenRouter models + ZDR
  console.log("[scout] Fetching OpenRouter models and ZDR endpoints...");
  const [orList, orZdr] = await Promise.all([fetchJson(OR_MODELS_URL), fetchJson(OR_ZDR_URL)]);
  if (!orList || !Array.isArray(orList.data)) throw new Error("OpenRouter models payload missing data[]");
  if (!orZdr || !Array.isArray(orZdr.data)) throw new Error("OpenRouter ZDR payload missing data[]");
  sourcesStatus.push({ name: "OpenRouter API", url: OR_MODELS_URL, status: "ok", count: orList.data.length });
  sourcesStatus.push({ name: "OpenRouter ZDR", url: OR_ZDR_URL, status: "ok", count: orZdr.data.length });

  const orIds = prevCatalog.models.map(m => m.openrouter_id).filter(Boolean);
  console.log(`[scout] Fetching OpenRouter host endpoints for ${orIds.length} catalog models...`);
  const hostsById = {};
  let hostsOk = 0;
  await mapPool(orIds, 4, async id => {
    const j = await fetchJson(`https://openrouter.ai/api/v1/models/${id}/endpoints`, 12000);
    if (j && j.data && typeof j.data.id === "string" && Array.isArray(j.data.endpoints)) {
      hostsById[j.data.id] = j.data;
      hostsOk++;
    }
  });
  sourcesStatus.push({ name: "OpenRouter Endpoints", url: OR_MODELS_URL, status: hostsOk > 0 ? "ok" : "warn", count: hostsOk, failed: orIds.length - hostsOk });

  const refreshed = refreshOpenRouter(prevCatalog, orList.data, opts.date, orZdr.data, hostsOk > 0 ? hostsById : null);
  const outCatalog = refreshed.catalog;
  outCatalog.internet_radar = buildInternetRadar(outCatalog, orList.data, opts.date);
  console.log(`[scout] Internet radar: ${outCatalog.internet_radar.models.length} recent major-lab OpenRouter models tracked.`);

  // 2. Hugging Face Hub (open-weight enrichment + live trending radar with min-count guard)
  try {
    console.log("[scout] Fetching Hugging Face Hub trending models and open-weight metadata...");
    const [hfEnrich, hfRadarRes] = await Promise.all([
      enrichOpenWeightWithHf(outCatalog, opts.date),
      fetchHfRadar(orList.data, opts.date)
    ]);
    const validCount = hfRadarRes.radar.models.length;
    if (validCount >= MIN_HF_RADAR_MODELS) {
      outCatalog.hf_radar = hfRadarRes.radar;
      sourcesStatus.push({
        name: "Hugging Face Hub API", url: HF_API_BASE,
        status: hfRadarRes.failed === 0 && hfEnrich.failed === 0 ? "ok" : "warn",
        count: validCount, failed: hfRadarRes.failed, enriched_catalog: hfEnrich.ok, enrich_failed: hfEnrich.failed
      });
    } else {
      console.warn(`[scout] WARN Hugging Face radar returned only ${validCount} models (<${MIN_HF_RADAR_MODELS}); keeping prior snapshot.`);
      if (prevCatalog.hf_radar) outCatalog.hf_radar = prevCatalog.hf_radar;
      sourcesStatus.push({
        name: "Hugging Face Hub API", url: HF_API_BASE, status: "warn",
        count: validCount, failed: hfRadarRes.failed, enriched_catalog: hfEnrich.ok, enrich_failed: hfEnrich.failed
      });
    }
    console.log(`[scout] Hugging Face: ${validCount} trending radar models (failed=${hfRadarRes.failed}), ${hfEnrich.ok} catalog models enriched (failed=${hfEnrich.failed}).`);
  } catch (e) {
    console.warn(`[scout] WARN Hugging Face fetch failed: ${e.message}`);
    if (prevCatalog.hf_radar) outCatalog.hf_radar = prevCatalog.hf_radar;
    sourcesStatus.push({ name: "Hugging Face Hub API", url: HF_API_BASE, status: "warn", error: e.message });
  }

  // 3. models.dev public internet registry
  try {
    console.log("[scout] Fetching models.dev internet registry...");
    const mdev = await fetchJson(MODELS_DEV_URL, 18000);
    const mdevMatched = enrichWithModelsDev(outCatalog, mdev);
    sourcesStatus.push({ name: "models.dev Registry", url: MODELS_DEV_URL, status: "ok", count: Object.keys(mdev || {}).length, matched_catalog: mdevMatched });
    console.log(`[scout] models.dev: ${Object.keys(mdev || {}).length} providers checked, ${mdevMatched} catalog models cross-referenced.`);
  } catch (e) {
    console.warn(`[scout] WARN models.dev fetch failed: ${e.message}`);
    sourcesStatus.push({ name: "models.dev Registry", url: MODELS_DEV_URL, status: "warn", error: e.message });
  }

  outCatalog.refresh_meta = {
    refreshed_at: new Date().toISOString(),
    date: opts.date,
    host: os.hostname(),
    sources: sourcesStatus
  };

  const bad = [];
  outCatalog.models.forEach(e => {
    const errs = S.validateEntry(e);
    if (errs.length) bad.push(`${e.id}: ${errs.join("; ")}`);
  });

  const meaningful = semanticFingerprint(outCatalog) !== prevFp;
  console.log(`[scout] Summary (${opts.date}): ${refreshed.updated} OpenRouter entries refreshed, ${outCatalog.models.length} catalog models, ${(outCatalog.hf_radar && outCatalog.hf_radar.models.length) || 0} HF radar models.`);
  console.log(`SCOUT_MEANINGFUL_CHANGE=${meaningful ? "true" : "false"}`);
  if (refreshed.changes.length) {
    console.log(`[scout] Changes (${refreshed.changes.length}):\n  ` + refreshed.changes.slice(0, 15).join("\n  ") + (refreshed.changes.length > 15 ? `\n  ... +${refreshed.changes.length - 15} more` : ""));
  }
  if (refreshed.missing.length) console.log(`[scout] Missing from OpenRouter list (left alone): ${refreshed.missing.join(", ")}`);
  if (bad.length) {
    console.error("Validation failed, nothing written:\n  " + bad.join("\n  "));
    process.exit(1);
  }
  if (opts.dryRun) {
    console.log("[scout] Dry run complete: nothing written.");
    return;
  }

  const tmpPath = catalogPath + ".tmp";
  fs.writeFileSync(tmpPath, JSON.stringify(outCatalog, null, 2) + "\n", "utf8");
  fs.renameSync(tmpPath, catalogPath);
  execFileSync(process.execPath, [path.join(ROOT, "tests", "sync_embedded_catalog.js")], { stdio: "inherit" });
  console.log("[scout] catalog.json written and embedded in index.html.");
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch(err => {
    console.error("[scout] FATAL:", err && err.stack ? err.stack : err);
    process.exit(1);
  });
}
