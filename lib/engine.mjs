import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(__dirname, "..");
export const DEFAULT_CATALOG_PATH = path.join(REPO_ROOT, "catalog.json");

// Load the exact pure engine exported by app.js without duplicating any math.
export const core = require("../app.js");

const DEFAULT_REQS_INPUT_PER_REQ = 1000;
const DEFAULT_REQS_OUTPUT_PER_REQ = 250;
const VALID_REQUIRES = new Set(["tools", "json", "reasoning", "zdr", "fallback", "backup", "backuphost", "local", "open_weights"]);
const SKIP_DIRS = new Set([
  ".git", "node_modules", "dist", "build", ".next", ".nuxt", ".output",
  "coverage", ".cache", ".venv", "venv", "__pycache__", ".playwright-cli", ".claude"
]);
const SKIP_FILES = new Set([
  "package-lock.json", "yarn.lock", "pnpm-lock.yaml", "bun.lockb", "Cargo.lock", "poetry.lock"
]);
const MAX_SCAN_BYTES = 1024 * 1024; // 1 MB per file

let cachedDefaultCatalog = null;

export function loadCatalog(catalogPath = DEFAULT_CATALOG_PATH) {
  const resolved = path.resolve(catalogPath);
  if (resolved === DEFAULT_CATALOG_PATH && cachedDefaultCatalog) {
    return cachedDefaultCatalog;
  }
  const raw = fs.readFileSync(resolved, "utf8");
  const parsed = JSON.parse(raw);
  if (!parsed || !Array.isArray(parsed.models)) {
    throw new Error(`Invalid catalog at ${resolved}: missing models array.`);
  }
  if (resolved === DEFAULT_CATALOG_PATH) {
    cachedDefaultCatalog = parsed;
  }
  return parsed;
}

export function resolveNow(now) {
  if (now instanceof Date) return now;
  if (typeof now === "number" && Number.isFinite(now)) return new Date(now);
  if (typeof now === "string" && now.trim()) {
    const iso = /^\d{4}-\d{2}-\d{2}$/.test(now.trim()) ? `${now.trim()}T00:00:00Z` : now.trim();
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) throw new Error(`Invalid date: ${now}`);
    return d;
  }
  return new Date();
}

function getCatalogObj(catalogOrModels) {
  if (!catalogOrModels) return loadCatalog();
  if (Array.isArray(catalogOrModels)) {
    return { catalog_date: null, models: catalogOrModels };
  }
  if (typeof catalogOrModels === "string") {
    return loadCatalog(catalogOrModels);
  }
  return catalogOrModels;
}

export function findModel(models, query) {
  if (!query || typeof query !== "string") return null;
  const q = query.trim();
  if (!q) return null;
  const ql = q.toLowerCase();

  for (const m of models) {
    if (m.id === q || m.openrouter_id === q) return m;
  }
  for (const m of models) {
    if ((m.id && m.id.toLowerCase() === ql) || (m.openrouter_id && m.openrouter_id.toLowerCase() === ql)) {
      return m;
    }
  }
  for (const m of models) {
    if (m.model && m.model.toLowerCase() === ql) return m;
  }
  return null;
}

export function parseRequires(requires) {
  if (!requires) return [];
  const rawList = Array.isArray(requires)
    ? requires
    : String(requires).split(",");
  const out = [];
  for (const item of rawList) {
    const token = String(item || "").trim().toLowerCase();
    if (!token) continue;
    const normalized = token.replace(/-/g, "");
    if (!VALID_REQUIRES.has(token) && !VALID_REQUIRES.has(normalized)) {
      throw new Error(
        `Unknown requirement "${item}". Valid values: tools, json, reasoning, zdr, fallback, local.`
      );
    }
    if (token === "backup" || normalized === "backuphost") out.push("fallback");
    else if (token === "open_weights") out.push("local");
    else out.push(token);
  }
  return Array.from(new Set(out));
}

function normalizeCacheShare(v) {
  if (v === undefined || v === null || v === "") return undefined;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) throw new Error(`Invalid cacheShare: ${v}`);
  return n > 1 ? n / 100 : n;
}

export function resolveMonthlyVolumes(options = {}, fallback = core.DEFAULT_SETTINGS) {
  const hasReqs = options.requestsPerMonth !== undefined && options.requestsPerMonth !== null;
  const hasInTok = options.inputTokens !== undefined && options.inputTokens !== null;
  const hasOutTok = options.outputTokens !== undefined && options.outputTokens !== null;
  const hasInM = options.inputM !== undefined && options.inputM !== null;
  const hasOutM = options.outputM !== undefined && options.outputM !== null;

  if (hasReqs) {
    const reqs = Number(options.requestsPerMonth);
    if (!Number.isFinite(reqs) || reqs < 0) throw new Error(`Invalid requestsPerMonth: ${options.requestsPerMonth}`);
    const inPerReq = hasInTok ? Number(options.inputTokens) : DEFAULT_REQS_INPUT_PER_REQ;
    const outPerReq = hasOutTok ? Number(options.outputTokens) : DEFAULT_REQS_OUTPUT_PER_REQ;
    if (!Number.isFinite(inPerReq) || inPerReq < 0) throw new Error(`Invalid inputTokens: ${options.inputTokens}`);
    if (!Number.isFinite(outPerReq) || outPerReq < 0) throw new Error(`Invalid outputTokens: ${options.outputTokens}`);
    const inputTokens = reqs * inPerReq;
    const outputTokens = reqs * outPerReq;
    return {
      inputTokens,
      outputTokens,
      inputM: inputTokens / 1e6,
      outputM: outputTokens / 1e6,
      requestsPerMonth: reqs,
      perRequest: { inputTokens: inPerReq, outputTokens: outPerReq }
    };
  }

  let inputM = fallback.inputM;
  let outputM = fallback.outputM;
  if (hasInTok) {
    const n = Number(options.inputTokens);
    if (!Number.isFinite(n) || n < 0) throw new Error(`Invalid inputTokens: ${options.inputTokens}`);
    inputM = n / 1e6;
  } else if (hasInM) {
    const n = Number(options.inputM);
    if (!Number.isFinite(n) || n < 0) throw new Error(`Invalid inputM: ${options.inputM}`);
    inputM = n;
  }
  if (hasOutTok) {
    const n = Number(options.outputTokens);
    if (!Number.isFinite(n) || n < 0) throw new Error(`Invalid outputTokens: ${options.outputTokens}`);
    outputM = n / 1e6;
  } else if (hasOutM) {
    const n = Number(options.outputM);
    if (!Number.isFinite(n) || n < 0) throw new Error(`Invalid outputM: ${options.outputM}`);
    outputM = n;
  }

  return {
    inputTokens: inputM * 1e6,
    outputTokens: outputM * 1e6,
    inputM,
    outputM,
    requestsPerMonth: null,
    perRequest: null
  };
}

export function buildProfile(options = {}) {
  const settings = { ...core.DEFAULT_SETTINGS };
  let presetUsed = null;
  let presetKeys = new Set();

  if (options.preset) {
    const presetObj = core.PRESETS.find((p) => p.id === options.preset);
    if (!presetObj) {
      const valid = core.PRESETS.map((p) => p.id).join(", ");
      throw new Error(`Unknown preset "${options.preset}". Valid presets: ${valid}`);
    }
    presetUsed = presetObj.id;
    const ps = core.presetSettings(presetObj.id);
    Object.assign(settings, ps);
    presetKeys = new Set(Object.keys(presetObj.settings || {}));
  }

  let suggestedFromTask = null;
  if (options.task && String(options.task).trim()) {
    suggestedFromTask = core.suggestFromText(String(options.task));
    for (const [k, v] of Object.entries(suggestedFromTask.settings || {})) {
      if (!presetKeys.has(k)) {
        settings[k] = v;
      }
    }
  }

  // Explicit overrides take highest precedence.
  if (options.taskType !== undefined) settings.taskType = options.taskType;
  if (options.modality !== undefined) settings.modality = options.modality;
  if (options.quality !== undefined) settings.quality = options.quality;
  if (options.latency !== undefined) settings.latency = options.latency;
  if (options.contextNeed !== undefined) {
    const ctx = Number(options.contextNeed);
    if (!Number.isFinite(ctx) || ctx <= 0) throw new Error(`Invalid contextNeed: ${options.contextNeed}`);
    settings.contextNeed = ctx;
  }
  if (options.budget !== undefined && options.budget !== null) {
    const b = Number(options.budget);
    if (!Number.isFinite(b) || b <= 0) throw new Error(`Invalid budget: ${options.budget}`);
    settings.budget = b;
  }
  if (options.monthlyCap !== undefined && options.monthlyCap !== null) {
    const cap = Number(options.monthlyCap);
    if (!Number.isFinite(cap) || cap <= 0) throw new Error(`Invalid monthlyCap: ${options.monthlyCap}`);
    settings.monthlyCap = cap;
  }
  if (options.localOnly !== undefined) settings.localOnly = Boolean(options.localOnly);
  if (options.zdr !== undefined) settings.zdr = Boolean(options.zdr);
  if (options.backupHost !== undefined) settings.backupHost = Boolean(options.backupHost);
  if (options.tools !== undefined) settings.tools = Boolean(options.tools);
  if (options.json !== undefined) settings.json = Boolean(options.json);
  if (options.reasoning !== undefined) settings.reasoning = Boolean(options.reasoning);
  if (options.useBatch !== undefined) settings.useBatch = Boolean(options.useBatch);
  if (options.cacheShare !== undefined) {
    settings.cacheShare = normalizeCacheShare(options.cacheShare);
  }
  if (options.weights !== undefined) {
    settings.weights = options.weights;
  }

  const reqs = parseRequires(options.requires);
  for (const r of reqs) {
    if (r === "tools") settings.tools = true;
    else if (r === "json") settings.json = true;
    else if (r === "reasoning") settings.reasoning = true;
    else if (r === "zdr") settings.zdr = true;
    else if (r === "fallback") settings.backupHost = true;
    else if (r === "local") settings.localOnly = true;
  }

  const volumes = resolveMonthlyVolumes(options, settings);
  settings.inputM = volumes.inputM;
  settings.outputM = volumes.outputM;

  const profile = core.profileFromSettings(settings);
  return { settings, profile, volumes, presetUsed, suggestedFromTask };
}

function summarizeRankedEntry(r, profile, now) {
  const m = r.model;
  const eff = core.effectivePrices(m, profile);
  const cost = core.monthlyCost(m, profile.inputTokens, profile.outputTokens, profile);
  const ret = core.retirement(m, now);
  const stale = core.staleStatus(m, now);
  const flags = core.dataFlags(m, now);
  return {
    rank: r.rank,
    id: m.id,
    openrouterId: m.openrouter_id || null,
    model: m.model,
    provider: m.provider,
    kind: m.kind,
    score: r.total,
    components: r.components,
    monthlyCostUsd: cost === null ? null : Math.round(cost * 10000) / 10000,
    blendedPricePerMtok: r.blended === null ? null : Math.round(r.blended * 10000) / 10000,
    effectivePrices: eff,
    listPrices: {
      inputPerMtok: m.input_price_per_mtok,
      outputPerMtok: m.output_price_per_mtok,
      cacheReadPerMtok: m.cache_read_price_per_mtok ?? null,
      batchInputPerMtok: m.batch_input_price_per_mtok ?? null,
      batchOutputPerMtok: m.batch_output_price_per_mtok ?? null
    },
    contextWindow: m.context_window,
    qualityTier: m.quality_tier,
    latencyClass: m.latency_class,
    capabilities: m.capabilities || null,
    openWeights: Boolean(m.open_weights),
    hostCount: core.hostCount(m, profile),
    zdrEndpoints: m.zdr ? m.zdr.endpoints : null,
    overBudget: Boolean(r.overBudget),
    why: r.explain ? r.explain.why : "",
    tradeoffs: r.explain ? r.explain.tradeoffs : "",
    retirement: ret,
    stale: stale.stale,
    flags: flags.map((f) => f.text)
  };
}

export function recommend(options = {}, catalogOrModels = null) {
  const cat = getCatalogObj(catalogOrModels);
  const now = resolveNow(options.now);
  const { settings, profile, volumes, presetUsed, suggestedFromTask } = buildProfile(options);
  const res = core.rankModels(cat.models, profile, now);
  const rb = core.robustness(res, options.robustnessOpts);
  const alt = core.cheaperAlternative(res.ranked, profile);
  const tips = core.tippingPoints(res);
  const grid = core.territoryGrid(cat.models, profile, now, { res: 24 });
  const border = core.borderDistance(grid, res.weights);
  const formattedTips = tips
    ? {
        summary: core.tipSentence(tips),
        near: Boolean(tips.near),
        single: Boolean(tips.single),
        nearest: tips.nearest
          ? {
              factor: tips.nearest.key,
              direction: tips.nearest.dir,
              fromShare: Math.round(tips.nearest.from * 1000) / 1000,
              toShare: Math.round(tips.nearest.share * 1000) / 1000,
              challengerId: tips.nearest.model.id,
              challengerModel: tips.nearest.model.model
            }
          : null,
        factors: (tips.factors || []).map((f) => ({
          factor: f.key,
          share: Math.round(f.share * 1000) / 1000,
          up: f.up ? { toShare: Math.round(f.up.share * 1000) / 1000, challengerId: f.up.model.id, challengerModel: f.up.model.model } : null,
          down: f.down ? { toShare: Math.round(f.down.share * 1000) / 1000, challengerId: f.down.model.id, challengerModel: f.down.model.model } : null
        }))
      }
    : null;
  const topN = Number.isInteger(options.top) && options.top > 0 ? options.top : 5;

  const shortlist = res.ranked.slice(0, topN).map((r) => summarizeRankedEntry(r, profile, now));
  const confidence = rb
    ? {
        samples: rb.samples,
        topWins: Math.round(rb.topShare * rb.samples),
        topShare: Math.round(rb.topShare * 10000) / 10000,
        verdict: rb.verdict,
        runnerUp: rb.runnerUp
          ? {
              id: rb.runnerUp.model.id,
              model: rb.runnerUp.model.model,
              twin: rb.runnerUp.twin,
              dominated: rb.runnerUp.dominated
            }
          : null,
        shares: rb.shares.map((s) => ({
          id: s.model.id,
          model: s.model.model,
          rank: s.rank,
          wins: Math.round(s.share * rb.samples),
          share: Math.round(s.share * 10000) / 10000
        }))
      }
    : null;

  const cheaperAlt = alt
    ? {
        id: alt.model.id,
        openrouterId: alt.model.openrouter_id || null,
        model: alt.model.model,
        rank: alt.rank,
        score: alt.total,
        scoreGap: alt.gap,
        monthlyCostUsd: Math.round(alt.cost * 10000) / 10000,
        savingsUsd: Math.round(alt.saves * 10000) / 10000,
        savingsPct: alt.topCost > 0 ? Math.round((alt.saves / alt.topCost) * 1000) / 10 : 0
      }
    : null;

  return {
    catalogDate: cat.catalog_date || null,
    preset: presetUsed,
    task: options.task || null,
    suggestedFromTask: suggestedFromTask ? suggestedFromTask.why : [],
    settings,
    profile: {
      taskType: profile.taskType,
      modality: profile.modality,
      quality: profile.quality,
      latency: profile.latency,
      contextNeed: profile.contextNeed,
      budget: profile.budget,
      monthlyCap: profile.monthlyCap,
      localOnly: profile.localOnly,
      inputTokens: profile.inputTokens,
      outputTokens: profile.outputTokens,
      requestsPerMonth: volumes.requestsPerMonth,
      cacheShare: profile.cacheShare,
      useBatch: profile.useBatch,
      needs: profile.needs,
      zdr: profile.zdr,
      backupHost: profile.backupHost
    },
    weights: res.weights,
    totalRanked: res.ranked.length,
    excludedCount: res.excluded.length,
    exclusionSummary: core.exclusionSummary(res.excluded),
    topPick: shortlist[0] || null,
    shortlist,
    confidence,
    cheaperAlternative: cheaperAlt,
    tippingPoints: formattedTips,
    borderDistance: border
      ? {
          distance: border.distance,
          winnerId: border.winnerId,
          winnerName: border.winnerName,
          challengerId: border.challengerId,
          challengerName: border.challengerName,
          margin: border.margin,
          disputed: border.disputed,
          flooded: border.flooded,
          summary: core.borderSentence(border)
        }
      : null,
    excluded: res.excluded.map((e) => ({
      id: e.model.id,
      model: e.model.model,
      kind: e.excludeKind,
      reason: e.excludeReason
    }))
  };
}

export function filterCatalog(options = {}, catalogOrModels = null) {
  const cat = getCatalogObj(catalogOrModels);
  const now = resolveNow(options.now);
  const reqs = parseRequires(options.requires);
  const needZdr = reqs.includes("zdr");
  const needFallback = reqs.includes("fallback");
  const needLocal = reqs.includes("local");
  const needCaps = reqs.filter((r) => core.CAPABILITIES.includes(r));

  const providerFilter = options.provider ? String(options.provider).trim().toLowerCase() : null;
  const taskFilter = options.task ? String(options.task).trim().toLowerCase() : null;
  const kindFilter = options.kind ? String(options.kind).trim().toLowerCase() : null;
  const modalityFilter = options.modality ? String(options.modality).trim().toLowerCase() : null;

  const probeProfile = { zdr: needZdr, localOnly: needLocal };

  const models = cat.models
    .filter((m) => {
      if (providerFilter && !String(m.provider || "").toLowerCase().includes(providerFilter)) return false;
      if (kindFilter && String(m.kind || "").toLowerCase() !== kindFilter) return false;
      if (taskFilter) {
        const fits = Array.isArray(m.task_fit) ? m.task_fit : [];
        if (!fits.includes(taskFilter)) return false;
      }
      if (modalityFilter) {
        const mods = Array.isArray(m.input_modalities) ? m.input_modalities : [];
        if (!mods.includes(modalityFilter)) return false;
      }
      if (needLocal && !m.open_weights) return false;
      for (const cap of needCaps) {
        if (!m.capabilities || m.capabilities[cap] !== true) return false;
      }
      if (needZdr && !needLocal) {
        if (!m.zdr || !(m.zdr.endpoints > 0)) return false;
      }
      if (needFallback && !needLocal) {
        const hc = core.hostCount(m, probeProfile);
        if (hc === null || hc < 2) return false;
      }
      return true;
    })
    .map((m) => {
      const ret = core.retirement(m, now);
      const stale = core.staleStatus(m, now);
      return {
        id: m.id,
        openrouterId: m.openrouter_id || null,
        model: m.model,
        provider: m.provider,
        kind: m.kind,
        contextWindow: m.context_window,
        inputPricePerMtok: m.input_price_per_mtok,
        outputPricePerMtok: m.output_price_per_mtok,
        cacheReadPricePerMtok: m.cache_read_price_per_mtok ?? null,
        batchInputPricePerMtok: m.batch_input_price_per_mtok ?? null,
        batchOutputPricePerMtok: m.batch_output_price_per_mtok ?? null,
        priceStatus: m.price_status,
        qualityTier: m.quality_tier,
        latencyClass: m.latency_class,
        taskFit: m.task_fit || [],
        inputModalities: m.input_modalities || [],
        openWeights: Boolean(m.open_weights),
        capabilities: m.capabilities || null,
        zdrEndpoints: m.zdr ? m.zdr.endpoints : null,
        hostCount: core.hostCount(m, probeProfile),
        retiresOn: m.retires_on || null,
        retirement: ret,
        lastVerified: m.last_verified,
        stale: stale.stale
      };
    });

  return {
    catalogDate: cat.catalog_date || null,
    totalInCatalog: cat.models.length,
    matchedCount: models.length,
    filters: {
      requires: reqs,
      provider: providerFilter,
      task: taskFilter,
      kind: kindFilter,
      modality: modalityFilter
    },
    models
  };
}

export function estimateMonthlyCost(options = {}, catalogOrModels = null) {
  const cat = getCatalogObj(catalogOrModels);
  if (!options.model) throw new Error("Missing required field: model");
  const model = findModel(cat.models, options.model);
  if (!model) {
    throw new Error(`Model "${options.model}" not found in catalog.`);
  }

  const volumes = resolveMonthlyVolumes(options, core.DEFAULT_SETTINGS);
  const cacheShare = normalizeCacheShare(options.cacheShare) ?? 0;
  const useBatch = Boolean(options.useBatch);
  const zdr = Boolean(options.zdr);
  const localOnly = Boolean(options.localOnly);

  const baseOpts = {
    inputTokens: volumes.inputTokens,
    outputTokens: volumes.outputTokens,
    cacheShare: 0,
    useBatch: false,
    zdr,
    localOnly
  };
  const chosenOpts = {
    inputTokens: volumes.inputTokens,
    outputTokens: volumes.outputTokens,
    cacheShare,
    useBatch,
    zdr,
    localOnly
  };
  const cacheOnlyOpts = { ...baseOpts, cacheShare };
  const batchOnlyOpts = { ...baseOpts, useBatch: true };

  const baseEff = core.effectivePrices(model, baseOpts);
  const chosenEff = core.effectivePrices(model, chosenOpts);
  const cacheOnlyEff = cacheShare > 0 ? core.effectivePrices(model, cacheOnlyOpts) : null;
  const batchOnlyEff = core.effectivePrices(model, batchOnlyOpts);

  const roundUsd = (v) => (v === null ? null : Math.round(v * 10000) / 10000);
  const standardMonthlyUsd = roundUsd(core.monthlyCost(model, volumes.inputTokens, volumes.outputTokens, baseOpts));
  const effectiveMonthlyUsd = roundUsd(core.monthlyCost(model, volumes.inputTokens, volumes.outputTokens, chosenOpts));
  const cacheOnlyMonthlyUsd = cacheShare > 0
    ? roundUsd(core.monthlyCost(model, volumes.inputTokens, volumes.outputTokens, cacheOnlyOpts))
    : null;
  const batchAvailable = Boolean(batchOnlyEff && batchOnlyEff.batch);
  const batchOnlyMonthlyUsd = batchAvailable
    ? roundUsd(core.monthlyCost(model, volumes.inputTokens, volumes.outputTokens, batchOnlyOpts))
    : null;

  const savingsUsd = standardMonthlyUsd !== null && effectiveMonthlyUsd !== null
    ? roundUsd(Math.max(0, standardMonthlyUsd - effectiveMonthlyUsd))
    : null;
  const savingsPct = standardMonthlyUsd && standardMonthlyUsd > 0 && savingsUsd !== null
    ? Math.round((savingsUsd / standardMonthlyUsd) * 1000) / 10
    : 0;

  let pricingMode = "standard";
  if (chosenEff && chosenEff.batch) pricingMode = "batch";
  else if (chosenEff && chosenEff.cache) pricingMode = "cache";

  return {
    model: {
      id: model.id,
      openrouterId: model.openrouter_id || null,
      name: model.model,
      provider: model.provider,
      priceStatus: model.price_status
    },
    volume: {
      inputTokens: volumes.inputTokens,
      outputTokens: volumes.outputTokens,
      inputM: Math.round(volumes.inputM * 10000) / 10000,
      outputM: Math.round(volumes.outputM * 10000) / 10000,
      requestsPerMonth: volumes.requestsPerMonth,
      perRequest: volumes.perRequest
    },
    options: {
      cacheShare,
      useBatch,
      zdr,
      localOnly
    },
    pricingMode,
    effectivePrices: chosenEff,
    breakdown: {
      standardMonthlyUsd,
      effectiveMonthlyUsd,
      cacheOnlyMonthlyUsd,
      batchOnlyMonthlyUsd,
      batchAvailable,
      cacheReadAvailable: typeof model.cache_read_price_per_mtok === "number",
      batchSkippedBecauseCacheCheaper: Boolean(chosenEff && chosenEff.batchSkipped),
      zdrRaisedPrice: Boolean(chosenEff && chosenEff.zdrRaised),
      savingsUsd,
      savingsPct
    },
    listPrices: {
      inputPerMtok: model.input_price_per_mtok,
      outputPerMtok: model.output_price_per_mtok,
      cacheReadPerMtok: model.cache_read_price_per_mtok ?? null,
      batchInputPerMtok: model.batch_input_price_per_mtok ?? null,
      batchOutputPerMtok: model.batch_output_price_per_mtok ?? null
    }
  };
}

function modelBlendedPrice(model) {
  if (model.kind === "embedding") {
    return core.blendedPrice(model, 1e6, 0, {});
  }
  return core.blendedPrice(model, 3e6, 1e6, {});
}

function findCheaperDropIns(target, models, now) {
  const targetBlend = modelBlendedPrice(target);
  if (targetBlend === null || targetBlend <= 0) return [];

  const targetCaps = target.capabilities || {};
  const targetMods = new Set(Array.isArray(target.input_modalities) ? target.input_modalities : []);
  const minCtx = typeof target.context_window === "number" ? Math.min(target.context_window, 128000) : 0;

  const candidates = [];
  for (const m of models) {
    if (m.id === target.id) continue;
    if (m.kind !== target.kind) continue;
    if (m.price_status === "unverified" || m.price_status === "self-hosted") continue;
    const ret = core.retirement(m, now);
    if (ret) continue; // skip retired or scheduled-to-retire models

    // Preserve quality tier (same or higher) when both are rated.
    if (target.quality_tier != null && m.quality_tier != null && m.quality_tier < target.quality_tier) {
      continue;
    }

    // Preserve required capabilities that the pinned model supports.
    if (target.kind !== "embedding") {
      let capsOk = true;
      for (const c of core.CAPABILITIES) {
        if (targetCaps[c] === true && (!m.capabilities || m.capabilities[c] !== true)) {
          capsOk = false;
          break;
        }
      }
      if (!capsOk) continue;
    }

    // Preserve vision support if pinned model takes images.
    if (targetMods.has("image") && !(Array.isArray(m.input_modalities) && m.input_modalities.includes("image"))) {
      continue;
    }

    if (minCtx > 0 && typeof m.context_window === "number" && m.context_window < minCtx) {
      continue;
    }

    const blend = modelBlendedPrice(m);
    if (blend === null || blend >= targetBlend * 0.9) continue; // at least 10% cheaper

    const savingsPct = Math.round(((targetBlend - blend) / targetBlend) * 1000) / 10;
    candidates.push({
      id: m.id,
      openrouterId: m.openrouter_id || null,
      model: m.model,
      provider: m.provider,
      qualityTier: m.quality_tier,
      inputPricePerMtok: m.input_price_per_mtok,
      outputPricePerMtok: m.output_price_per_mtok,
      blendedPricePerMtok: Math.round(blend * 10000) / 10000,
      savingsPct
    });
  }

  candidates.sort((a, b) => {
    const qa = a.qualityTier ?? 0;
    const qb = b.qualityTier ?? 0;
    if (qb !== qa) return qb - qa;
    return a.blendedPricePerMtok - b.blendedPricePerMtok;
  });

  return candidates.slice(0, 2);
}

function findReplacementsForRetired(target, models, now) {
  const activeModels = models.filter((m) => m.id !== target.id && !core.retirement(m, now));
  const settings = {
    ...core.DEFAULT_SETTINGS,
    taskType: target.kind === "embedding" ? "embeddings" : (Array.isArray(target.task_fit) && target.task_fit[0]) || "chat",
    quality: target.quality_tier >= 5 ? "frontier" : target.quality_tier >= 3 ? "good" : "basic",
    tools: Boolean(target.capabilities && target.capabilities.tools),
    json: Boolean(target.capabilities && target.capabilities.json),
    reasoning: Boolean(target.capabilities && target.capabilities.reasoning),
    modality: Array.isArray(target.input_modalities) && target.input_modalities.includes("image") && target.kind !== "embedding"
      ? "image"
      : "text"
  };
  const profile = core.profileFromSettings(settings);
  const res = core.rankModels(activeModels, profile, now);
  return res.ranked.slice(0, 2).map((r) => ({
    id: r.model.id,
    openrouterId: r.model.openrouter_id || null,
    model: r.model.model,
    provider: r.model.provider,
    qualityTier: r.model.quality_tier,
    score: r.total,
    inputPricePerMtok: r.model.input_price_per_mtok,
    outputPricePerMtok: r.model.output_price_per_mtok
  }));
}

export function checkPinnedModels(refs, options = {}, catalogOrModels = null) {
  const cat = getCatalogObj(catalogOrModels);
  const now = resolveNow(options.now);

  let models = cat.models;
  let liveMerged = false;
  if (Array.isArray(options.liveData) && options.liveData.length > 0) {
    const merged = core.mergeLive(cat.models, options.liveData, now);
    models = merged.models;
    liveMerged = true;
  }

  const normalized = (refs || []).map((item) => {
    if (typeof item === "string") {
      return { query: item.trim(), file: null, line: null };
    }
    return {
      query: String(item.matchedId || item.id || item.model || "").trim(),
      file: item.file || null,
      line: item.line || null
    };
  }).filter((x) => x.query.length > 0);

  // Group occurrences by matched catalog model or unknown query.
  const groups = new Map();
  for (const occ of normalized) {
    const found = findModel(models, occ.query);
    const key = found ? `id:${found.id}` : `unknown:${occ.query.toLowerCase()}`;
    if (!groups.has(key)) {
      groups.set(key, { model: found, query: occ.query, occurrences: [] });
    }
    if (occ.file) {
      groups.get(key).occurrences.push({ file: occ.file, line: occ.line, matchedId: occ.query });
    }
  }

  const findings = [];
  let retiredCount = 0;
  let retiringCount = 0;
  let priceChangedCount = 0;
  let cheaperAlternativeCount = 0;
  let staleCount = 0;
  let unknownCount = 0;

  for (const g of groups.values()) {
    if (!g.model) {
      unknownCount++;
      findings.push({
        id: g.query,
        openrouterId: null,
        model: null,
        status: "unknown",
        message: `"${g.query}" is not in the Model Scout catalog.`,
        occurrences: g.occurrences,
        retirement: null,
        stale: null,
        priceChange: null,
        cheaperAlternatives: [],
        recommendedReplacements: []
      });
      continue;
    }

    const m = g.model;
    const ret = core.retirement(m, now);
    const stale = core.staleStatus(m, now);
    const cheaperAlts = findCheaperDropIns(m, models, now);

    let priceChange = null;
    if (liveMerged && m.live && m.live.before) {
      const beforeIn = m.live.before.input_price_per_mtok;
      const beforeOut = m.live.before.output_price_per_mtok;
      if (beforeIn !== m.input_price_per_mtok || beforeOut !== m.output_price_per_mtok) {
        priceChange = {
          beforeInputPerMtok: beforeIn,
          afterInputPerMtok: m.input_price_per_mtok,
          inputChangePct: core.pctChange(beforeIn, m.input_price_per_mtok),
          beforeOutputPerMtok: beforeOut,
          afterOutputPerMtok: m.output_price_per_mtok,
          outputChangePct: core.pctChange(beforeOut, m.output_price_per_mtok)
        };
        priceChangedCount++;
      }
    }

    let status = "ok";
    let recommendedReplacements = [];
    if (ret && ret.past) {
      status = "retired";
      retiredCount++;
      recommendedReplacements = findReplacementsForRetired(m, models, now);
    } else if (ret) {
      status = "retiring";
      retiringCount++;
      recommendedReplacements = findReplacementsForRetired(m, models, now);
    } else if (priceChange) {
      status = "price_changed";
    } else if (stale.stale) {
      status = "stale";
    }

    if (stale.stale) staleCount++;
    if (cheaperAlts.length > 0) cheaperAlternativeCount++;

    const blend = modelBlendedPrice(m);
    findings.push({
      id: m.id,
      openrouterId: m.openrouter_id || null,
      model: m.model,
      provider: m.provider,
      status,
      inputPricePerMtok: m.input_price_per_mtok,
      outputPricePerMtok: m.output_price_per_mtok,
      blendedPricePerMtok: blend === null ? null : Math.round(blend * 10000) / 10000,
      retirement: ret,
      stale: stale.stale ? stale.reason : null,
      priceChange,
      cheaperAlternatives: cheaperAlts,
      recommendedReplacements,
      occurrences: g.occurrences
    });
  }

  const order = { retired: 0, retiring: 1, price_changed: 2, stale: 3, ok: 4, unknown: 5 };
  findings.sort((a, b) => (order[a.status] ?? 9) - (order[b.status] ?? 9) || a.id.localeCompare(b.id));

  return {
    catalogDate: cat.catalog_date || null,
    checkedAt: now.toISOString().slice(0, 10),
    livePricingChecked: liveMerged,
    summary: {
      totalPinnedModels: findings.length,
      totalOccurrences: normalized.length,
      retired: retiredCount,
      retiring: retiringCount,
      priceChanged: priceChangedCount,
      stale: staleCount,
      withCheaperAlternatives: cheaperAlternativeCount,
      unknown: unknownCount
    },
    findings
  };
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function isLikelyBinary(buf) {
  const len = Math.min(buf.length, 4096);
  for (let i = 0; i < len; i++) {
    if (buf[i] === 0) return true;
  }
  return false;
}

function collectFiles(targets) {
  const files = [];
  const seen = new Set();

  function walk(p) {
    const resolved = path.resolve(p);
    if (seen.has(resolved)) return;
    seen.add(resolved);

    let st;
    try {
      st = fs.lstatSync(resolved);
    } catch {
      throw new Error(`Path not found: ${p}`);
    }
    if (st.isSymbolicLink()) return;
    if (st.isFile()) {
      const base = path.basename(resolved);
      if (SKIP_FILES.has(base)) return;
      if (st.size <= MAX_SCAN_BYTES) files.push(resolved);
      return;
    }
    if (st.isDirectory()) {
      for (const entry of fs.readdirSync(resolved)) {
        if (SKIP_DIRS.has(entry)) continue;
        walk(path.join(resolved, entry));
      }
    }
  }

  for (const t of targets) walk(t);
  files.sort();
  return files;
}

export function scanPaths(targets, options = {}, catalogOrModels = null) {
  const cat = getCatalogObj(catalogOrModels);
  const targetList = Array.isArray(targets) && targets.length ? targets : ["."];
  const files = collectFiles(targetList);

  // Build token list sorted longest-first so full openrouter_id wins over short id.
  const tokens = [];
  const tokenSet = new Set();
  for (const m of cat.models) {
    for (const id of [m.openrouter_id, m.id]) {
      if (id && !tokenSet.has(id)) {
        tokenSet.add(id);
        tokens.push(id);
      }
    }
  }
  tokens.sort((a, b) => b.length - a.length);

  const pattern = tokens.length
    ? new RegExp(`(?<![A-Za-z0-9._/-])(${tokens.map(escapeRegExp).join("|")})(?![A-Za-z0-9._/-])`, "g")
    : null;

  const baseDir = options.baseDir ? path.resolve(options.baseDir) : process.cwd();
  const occurrences = [];
  let scannedFiles = 0;

  for (const filePath of files) {
    let buf;
    try {
      buf = fs.readFileSync(filePath);
    } catch {
      continue;
    }
    if (isLikelyBinary(buf)) continue;
    scannedFiles++;
    if (!pattern) continue;

    const text = buf.toString("utf8");
    const lines = text.split(/\r?\n/);
    const relPath = path.relative(baseDir, filePath) || path.basename(filePath);

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      pattern.lastIndex = 0;
      let match;
      while ((match = pattern.exec(line)) !== null) {
        occurrences.push({
          file: relPath,
          line: i + 1,
          matchedId: match[1]
        });
      }
    }
  }

  const report = checkPinnedModels(occurrences, options, cat);
  return {
    ...report,
    scannedFiles,
    targets: targetList
  };
}

export function buildSnippet(modelQuery, options = {}, catalogOrModels = null) {
  const cat = getCatalogObj(catalogOrModels);
  const now = resolveNow(options.now);
  const target = findModel(cat.models, modelQuery);
  if (!target) {
    throw new Error(`Model "${modelQuery}" not found in catalog.`);
  }
  if (!target.openrouter_id) {
    throw new Error(
      `Model "${target.id}" (${target.model}) does not have an OpenRouter chat endpoint (kind: ${target.kind}).`
    );
  }

  const lang = String(options.lang || "curl").toLowerCase();
  if (!Object.prototype.hasOwnProperty.call(core.SNIPPET_LANGS, lang)) {
    throw new Error(`Unsupported snippet language "${lang}". Valid values: curl, python, javascript.`);
  }

  const inferredQuality = target.quality_tier >= 5 ? "frontier" : target.quality_tier >= 3 ? "good" : "basic";
  const { profile } = buildProfile({
    requires: options.requires,
    taskType: target.kind === "embedding" ? "embeddings" : "chat",
    quality: options.quality || inferredQuality
  });

  const withFallback = Boolean(options.fallback);
  const list = [{ id: target.id, openrouter_id: target.openrouter_id, name: target.model, rank: 1 }];

  if (withFallback) {
    const activeModels = cat.models.filter((m) => !core.retirement(m, now));
    const res = core.rankModels(activeModels, profile, now);
    const rankedFallback = core.snippetModels(res, profile, true);
    for (const candidate of rankedFallback) {
      if (candidate.id === target.id) continue;
      if (list.length >= 3) break;
      list.push({ ...candidate, rank: list.length + 1 });
    }
  }

  const body = core.snippetBody(list, profile);
  const code = core.codeSnippet(lang, list, profile);
  const notes = core.snippetNotes(list, profile);

  return {
    lang,
    fallback: withFallback,
    models: list,
    body,
    code,
    notes
  };
}

export async function fetchLiveOpenRouterData(fetchFn = globalThis.fetch, timeoutMs = 10000) {
  if (typeof fetchFn !== "function") {
    throw new Error("Fetch API is not available in this Node runtime.");
  }
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await fetchFn("https://openrouter.ai/api/v1/models", { signal: ac.signal });
    if (!res.ok) throw new Error(`OpenRouter returned HTTP ${res.status}`);
    const json = await res.json();
    if (!json || !Array.isArray(json.data)) throw new Error("Unexpected OpenRouter response shape.");
    return json.data;
  } finally {
    clearTimeout(timer);
  }
}

export function formatCheckMarkdown(report) {
  const s = report.summary;
  const lines = [
    "## Model Scout Check",
    "",
    `- Scanned files: **${report.scannedFiles ?? "N/A"}**`,
    `- Pinned catalog models found: **${s.totalPinnedModels}** (${s.totalOccurrences} occurrence${s.totalOccurrences === 1 ? "" : "s"})`,
    `- Retired: **${s.retired}** | Scheduled to retire: **${s.retiring}** | Price changes: **${s.priceChanged}** | Cheaper drop-in alternatives: **${s.withCheaperAlternatives}**`,
    `- Catalog date: \`${report.catalogDate || "unknown"}\` (checked \`${report.checkedAt}\`)`
  ];

  if (!report.findings.length) {
    lines.push("", "No catalog model IDs found in scanned paths.");
    return lines.join("\n") + "\n";
  }

  lines.push(
    "",
    "| Model | Status | Price (in / out per 1M) | Locations | Notes |",
    "| --- | --- | --- | --- | --- |"
  );

  for (const f of report.findings) {
    const name = f.openrouterId ? `\`${f.openrouterId}\`` : `\`${f.id}\``;
    const statusLabel = f.status.toUpperCase();
    const price = f.inputPricePerMtok != null && f.outputPricePerMtok != null
      ? `$${f.inputPricePerMtok} / $${f.outputPricePerMtok}`
      : "unverified";
    const locs = f.occurrences.length
      ? f.occurrences.slice(0, 3).map((o) => `\`${o.file}:${o.line}\``).join(", ") +
        (f.occurrences.length > 3 ? ` (+${f.occurrences.length - 3} more)` : "")
      : "-";
    const noteParts = [];
    if (f.retirement) noteParts.push(f.retirement.text);
    if (f.priceChange) {
      noteParts.push(
        `Price moved: $${f.priceChange.beforeInputPerMtok}/$${f.priceChange.beforeOutputPerMtok} -> $${f.priceChange.afterInputPerMtok}/$${f.priceChange.afterOutputPerMtok}`
      );
    }
    if (f.stale) noteParts.push(f.stale);
    if (f.recommendedReplacements && f.recommendedReplacements.length) {
      noteParts.push(
        "Replace with: " + f.recommendedReplacements.map((r) => `${r.model} (\`${r.openrouterId || r.id}\`)`).join(", ")
      );
    } else if (f.cheaperAlternatives && f.cheaperAlternatives.length) {
      const topAlt = f.cheaperAlternatives[0];
      noteParts.push(
        `Cheaper drop-in: ${topAlt.model} (\`${topAlt.openrouterId || topAlt.id}\`, saves ${topAlt.savingsPct}%)`
      );
    }
    if (!noteParts.length) noteParts.push("Active, verified");
    const safeNotes = noteParts.join(" ").replace(/\|/g, "/");
    lines.push(`| ${name} | ${statusLabel} | ${price} | ${locs} | ${safeNotes} |`);
  }

  return lines.join("\n") + "\n";
}
