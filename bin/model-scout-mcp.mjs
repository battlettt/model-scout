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
  checkPinnedModels,
  estimateMonthlyCost
} from "../lib/engine.mjs";

const PKG = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "package.json"), "utf8"));
const SUPPORTED_PROTOCOLS = ["2025-06-18", "2025-03-26", "2024-11-05"];
const DEFAULT_PROTOCOL = "2024-11-05";

export const MCP_TOOLS = [
  {
    name: "recommend_model",
    description:
      "Rank LLMs from the Model Scout catalog for a task or preset with weighted scoring, 300-rerun Monte Carlo confidence check, tipping points, and monthly cost estimate.",
    inputSchema: {
      type: "object",
      properties: {
        task: {
          type: "string",
          description: "Plain-language task description (keywords infer task type, capabilities, budget, privacy, and latency)."
        },
        preset: {
          type: "string",
          enum: core.PRESETS.map((p) => p.id),
          description: "Optional named preset scenario."
        },
        taskType: {
          type: "string",
          enum: ["chat", "code", "rag", "vision", "embeddings", "agentic"],
          description: "Explicit task category."
        },
        quality: {
          type: "string",
          enum: ["basic", "good", "frontier"],
          description: "Quality bar."
        },
        latency: {
          type: "string",
          enum: ["fast", "balanced", "any"],
          description: "Speed target."
        },
        contextNeed: {
          type: "number",
          description: "Longest expected input in tokens."
        },
        modality: {
          type: "string",
          enum: ["text", "image", "file", "audio", "video"],
          description: "Required input modality."
        },
        budget: {
          type: "number",
          description: "Soft budget target in USD per million blended tokens."
        },
        monthlyCap: {
          type: "number",
          description: "Hard monthly spend limit in USD."
        },
        requires: {
          type: "array",
          items: { type: "string", enum: ["tools", "json", "reasoning", "zdr", "fallback", "local"] },
          description: "Hard capability or hosting requirements."
        },
        localOnly: {
          type: "boolean",
          description: "Require open-weight models that can run locally."
        },
        inputTokens: {
          type: "number",
          description: "Input tokens (monthly total, or per-request when requestsPerMonth is set)."
        },
        outputTokens: {
          type: "number",
          description: "Output tokens (monthly total, or per-request when requestsPerMonth is set)."
        },
        requestsPerMonth: {
          type: "number",
          description: "Monthly request count (multiplies per-request inputTokens and outputTokens)."
        },
        cacheShare: {
          type: "number",
          description: "Fraction of input tokens served from prompt cache (0 to 0.95)."
        },
        useBatch: {
          type: "boolean",
          description: "Allow batch API pricing where cheaper."
        },
        top: {
          type: "integer",
          minimum: 1,
          maximum: 50,
          description: "Maximum number of ranked models to return (default 5)."
        },
        now: {
          type: "string",
          description: "Optional ISO date (YYYY-MM-DD) for deterministic retirement and staleness checks."
        }
      },
      additionalProperties: false
    }
  },
  {
    name: "list_models",
    description:
      "List models in the Model Scout catalog, optionally filtered by capabilities, zero-data-retention, backup hosts, local open-weight availability, provider, task fit, or modality.",
    inputSchema: {
      type: "object",
      properties: {
        requires: {
          type: "array",
          items: { type: "string", enum: ["tools", "json", "reasoning", "zdr", "fallback", "local"] },
          description: "Filter models that satisfy all listed requirements."
        },
        provider: {
          type: "string",
          description: "Filter by provider name (case-insensitive substring)."
        },
        task: {
          type: "string",
          enum: ["chat", "code", "rag", "vision", "embeddings", "agentic"],
          description: "Filter by task fit."
        },
        kind: {
          type: "string",
          enum: ["generation", "embedding"],
          description: "Filter by model kind."
        },
        modality: {
          type: "string",
          enum: ["text", "image", "file", "audio", "video"],
          description: "Filter by supported input modality."
        },
        now: {
          type: "string",
          description: "Optional ISO date (YYYY-MM-DD) for deterministic retirement and staleness checks."
        }
      },
      additionalProperties: false
    }
  },
  {
    name: "check_pinned_models",
    description:
      "Audit a list of pinned model IDs or OpenRouter IDs against the catalog for retirements, scheduled expirations, staleness, and cheaper drop-in alternatives.",
    inputSchema: {
      type: "object",
      required: ["models"],
      properties: {
        models: {
          type: "array",
          items: { type: "string" },
          description: "List of model IDs or OpenRouter IDs (for example, openai/gpt-6-astra or claude-sonnet-5.5)."
        },
        now: {
          type: "string",
          description: "Optional ISO date (YYYY-MM-DD) for deterministic retirement checks."
        }
      },
      additionalProperties: false
    }
  },
  {
    name: "estimate_monthly_cost",
    description:
      "Estimate monthly USD spend for a catalog model at a given token or request volume, including prompt caching, batch API pricing (never stacked; whichever is cheaper wins), and ZDR endpoint pricing.",
    inputSchema: {
      type: "object",
      required: ["model"],
      properties: {
        model: {
          type: "string",
          description: "Catalog model ID, OpenRouter ID, or display name."
        },
        inputTokens: {
          type: "number",
          description: "Input tokens (monthly total, or per-request when requestsPerMonth is set)."
        },
        outputTokens: {
          type: "number",
          description: "Output tokens (monthly total, or per-request when requestsPerMonth is set)."
        },
        requestsPerMonth: {
          type: "number",
          description: "Monthly request count (multiplies per-request tokens)."
        },
        inputM: {
          type: "number",
          description: "Input volume in millions of tokens per month."
        },
        outputM: {
          type: "number",
          description: "Output volume in millions of tokens per month."
        },
        cacheShare: {
          type: "number",
          description: "Fraction of input tokens served from prompt cache (0 to 0.95)."
        },
        useBatch: {
          type: "boolean",
          description: "Use batch API pricing when listed and cheaper."
        },
        zdr: {
          type: "boolean",
          description: "Use zero-data-retention endpoint pricing (sets batch aside)."
        }
      },
      additionalProperties: false
    }
  }
];

function toolSuccess(data) {
  return {
    content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
    structuredContent: data,
    isError: false
  };
}

function toolError(message) {
  return {
    content: [{ type: "text", text: `Error: ${message}` }],
    isError: true
  };
}

export function createMcpHandler(options = {}) {
  const catalog = options.catalog || (options.catalogPath ? loadCatalog(options.catalogPath) : loadCatalog());

  return function handleMessage(msg) {
    if (!msg || typeof msg !== "object" || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") {
      return {
        jsonrpc: "2.0",
        id: msg && msg.id !== undefined ? msg.id : null,
        error: { code: -32600, message: "Invalid JSON-RPC 2.0 request." }
      };
    }

    const isNotification = msg.id === undefined || msg.id === null && msg.method.startsWith("notifications/");

    if (msg.method === "notifications/initialized" || msg.method.startsWith("notifications/")) {
      return null;
    }

    if (msg.method === "initialize") {
      const requested = msg.params && typeof msg.params.protocolVersion === "string"
        ? msg.params.protocolVersion
        : DEFAULT_PROTOCOL;
      const protocolVersion = SUPPORTED_PROTOCOLS.includes(requested) ? requested : DEFAULT_PROTOCOL;
      return {
        jsonrpc: "2.0",
        id: msg.id,
        result: {
          protocolVersion,
          capabilities: {
            tools: { listChanged: false }
          },
          serverInfo: {
            name: "model-scout",
            version: PKG.version
          }
        }
      };
    }

    if (msg.method === "ping") {
      return { jsonrpc: "2.0", id: msg.id, result: {} };
    }

    if (msg.method === "tools/list") {
      return {
        jsonrpc: "2.0",
        id: msg.id,
        result: { tools: MCP_TOOLS }
      };
    }

    if (msg.method === "tools/call") {
      const params = msg.params || {};
      const name = params.name;
      const args = params.arguments && typeof params.arguments === "object" ? params.arguments : {};

      try {
        let result;
        if (name === "recommend_model") {
          result = recommend(args, catalog);
        } else if (name === "list_models") {
          result = filterCatalog(args, catalog);
        } else if (name === "check_pinned_models") {
          if (!Array.isArray(args.models)) {
            return {
              jsonrpc: "2.0",
              id: msg.id,
              result: toolError('Parameter "models" must be an array of model ID strings.')
            };
          }
          result = checkPinnedModels(args.models, { now: args.now }, catalog);
        } else if (name === "estimate_monthly_cost") {
          result = estimateMonthlyCost(args, catalog);
        } else {
          return {
            jsonrpc: "2.0",
            id: msg.id,
            error: { code: -32602, message: `Unknown tool: ${name}` }
          };
        }
        return { jsonrpc: "2.0", id: msg.id, result: toolSuccess(result) };
      } catch (err) {
        return { jsonrpc: "2.0", id: msg.id, result: toolError(err.message) };
      }
    }

    if (isNotification) return null;

    return {
      jsonrpc: "2.0",
      id: msg.id,
      error: { code: -32601, message: `Method not found: ${msg.method}` }
    };
  };
}

export function startStdioServer(options = {}) {
  const input = options.input || process.stdin;
  const output = options.output || process.stdout;
  const handle = createMcpHandler(options);

  let buffer = Buffer.alloc(0);
  let framing = null; // "ndjson" | "content-length"

  function send(response) {
    if (!response) return;
    const payload = JSON.stringify(response);
    if (framing === "content-length") {
      const byteLen = Buffer.byteLength(payload, "utf8");
      output.write(`Content-Length: ${byteLen}\r\n\r\n${payload}`);
    } else {
      output.write(`${payload}\n`);
    }
  }

  function processRawJson(raw) {
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      send({
        jsonrpc: "2.0",
        id: null,
        error: { code: -32700, message: "Parse error: invalid JSON." }
      });
      return;
    }
    const resp = handle(msg);
    send(resp);
  }

  function drain() {
    while (buffer.length > 0) {
      if (!framing) {
        const preview = buffer.toString("utf8", 0, Math.min(buffer.length, 32));
        if (/^\s*Content-Length:/i.test(preview)) {
          framing = "content-length";
        } else if (preview.trim().length > 0) {
          framing = "ndjson";
        } else {
          // Only whitespace so far; strip leading newlines.
          const trimmed = buffer.toString("utf8").trimStart();
          buffer = Buffer.from(trimmed, "utf8");
          return;
        }
      }

      if (framing === "content-length") {
        const sepIdx = buffer.indexOf("\r\n\r\n");
        if (sepIdx < 0) return;
        const headerText = buffer.toString("utf8", 0, sepIdx);
        const match = headerText.match(/Content-Length:\s*(\d+)/i);
        if (!match) {
          buffer = buffer.subarray(sepIdx + 4);
          send({
            jsonrpc: "2.0",
            id: null,
            error: { code: -32700, message: "Parse error: missing Content-Length header." }
          });
          continue;
        }
        const length = Number(match[1]);
        const bodyStart = sepIdx + 4;
        if (buffer.length < bodyStart + length) return;
        const body = buffer.toString("utf8", bodyStart, bodyStart + length);
        buffer = buffer.subarray(bodyStart + length);
        processRawJson(body);
      } else {
        const nlIdx = buffer.indexOf("\n");
        if (nlIdx < 0) return;
        const line = buffer.toString("utf8", 0, nlIdx).trim();
        buffer = buffer.subarray(nlIdx + 1);
        if (!line) continue;
        processRawJson(line);
      }
    }
  }

  input.on("data", (chunk) => {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), "utf8");
    buffer = Buffer.concat([buffer, buf]);
    drain();
  });

  input.on("end", () => {
    if (framing !== "content-length" && buffer.length > 0) {
      const rest = buffer.toString("utf8").trim();
      buffer = Buffer.alloc(0);
      if (rest) processRawJson(rest);
    }
  });
}

function parseServerArgs(argv) {
  let catalogPath = process.env.MODEL_SCOUT_CATALOG || null;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--catalog" && argv[i + 1]) {
      catalogPath = argv[++i];
    } else if (argv[i].startsWith("--catalog=")) {
      catalogPath = argv[i].slice("--catalog=".length);
    }
  }
  return { catalogPath };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const { catalogPath } = parseServerArgs(process.argv.slice(2));
  startStdioServer({ catalogPath });
}
