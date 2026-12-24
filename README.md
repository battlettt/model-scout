# Model Scout

Zero-dependency LLM recommender, monthly cost estimator, pinned-model auditor, MCP server, GitHub Action, and static web app. Every surface shares the exact same pure scoring engine (`app.js`), 300-rerun Monte Carlo confidence check, and verified catalog (`catalog.json`).

The first screen is a territory map. Each point is a mix of three priorities. The ranker names the winner there, relief shows how decisive the win is, and constraints flood land when a model is ruled out. `model-scout map` (or `scout map`) prints the same map in the terminal and can write SVG. Recommend, the CLI stability lines, and MCP `recommend_model` now include the distance to the nearest border.

Live web app: https://battlettt.github.io/model-scout/

## CLI

Requires Node.js 18 or later. Run directly with `npx` (zero dependencies):

```bash
# Rank models for a plain-language task with 300-rerun confidence and monthly cost
npx github:battlettt/model-scout recommend \
  --task "Code review agent calling tools and returning JSON" \
  --budget 3 \
  --requires tools,json,zdr,fallback \
  --input-tokens 4000 \
  --output-tokens 800 \
  --requests-per-month 25000

# Use a built-in preset and get machine-readable JSON
npx github:battlettt/model-scout recommend --preset coding-agent --json

# List models filtered by hard requirements (tools, json, reasoning, zdr, fallback, local)
npx github:battlettt/model-scout catalog --requires tools,json,zdr,fallback

# Audit code and config files for pinned catalog model IDs, retirements, and cheaper drop-ins
npx github:battlettt/model-scout check ./src --fail-on-retired

# Print a ready-to-use OpenRouter request with automatic fallback models
npx github:battlettt/model-scout snippet anthropic/claude-sonnet-5.5 --fallback --lang javascript

# Territory map of who wins at each mix of quality, cost and speed
npx github:battlettt/model-scout map --preset coding-agent --svg survey.svg
```

### CLI commands

- `recommend`: Ranks catalog models against task keywords, presets (`support`, `coding-agent`, `bulk`, `contracts`, `private`, `screens`, `search`), budget/spend caps, capability and hosting requirements (`tools`, `json`, `reasoning`, `zdr`, `fallback`, `local`), prompt cache share, and batch pricing. Runs the 300-rerun seeded Monte Carlo confidence check and reports tipping points and cheaper alternatives within 5 points.
- `catalog`: Lists models in `catalog.json` with pricing, context window, quality tier, capabilities, ZDR endpoints, and provider host counts. Supports `--requires`, `--provider`, `--task`, `--kind`, `--modality`, and `--json`.
- `check <file-or-dir>`: Scans files or directories for pinned catalog model IDs (`openrouter_id` or short `id`). Reports retired models, scheduled retirements, stale verification dates, optional live OpenRouter price changes (`--live`), and cheaper drop-in alternatives. Exits non-zero when `--fail-on-retired` (or `--fail-on-retiring`) is set. Supports `--markdown` and `--json`.
- `snippet <model-id>`: Outputs a `curl`, `python` (stdlib), or `javascript` (`fetch`) OpenRouter request reading `OPENROUTER_API_KEY` from the environment. Pass `--fallback` to include up to two ranked compatible fallback models via OpenRouter's `models` array.
- `map` (alias `scout map`): Prints the territory map in the terminal. `--svg` writes a survey sheet. `--axes` picks the three mapped factors. Recommend output includes the distance to the nearest border.

## MCP Server (Claude Code and Cursor)

`model-scout-mcp` is a zero-dependency JSON-RPC 2.0 stdio MCP server exposing four tools:

- `recommend_model`: Weighted ranking, monthly cost estimate, tipping points, and 300-rerun confidence check for a task or preset.
- `list_models`: Catalog listing filterable by capabilities, ZDR, backup hosts, local open weights, provider, task fit, and modality.
- `check_pinned_models`: Audits a list of pinned model IDs for retirements, staleness, and cheaper drop-in alternatives.
- `estimate_monthly_cost`: Monthly spend breakdown including prompt caching, batch pricing (never stacked; whichever is cheaper wins), and ZDR endpoint pricing.

### Claude Code

Add to your project `.mcp.json` or register via CLI:

```bash
claude mcp add model-scout -- npx -y --package github:battlettt/model-scout model-scout-mcp
```

Or in `.mcp.json`:

```json
{
  "mcpServers": {
    "model-scout": {
      "command": "npx",
      "args": ["-y", "--package", "github:battlettt/model-scout", "model-scout-mcp"]
    }
  }
}
```

### Cursor

Add to `.cursor/mcp.json` (project) or `~/.cursor/mcp.json` (global):

```json
{
  "mcpServers": {
    "model-scout": {
      "command": "npx",
      "args": ["-y", "--package", "github:battlettt/model-scout", "model-scout-mcp"]
    }
  }
}
```

If you have cloned the repository locally, point directly at `node /path/to/model-scout/bin/model-scout-mcp.mjs`.

## GitHub Action

Use `battlettt/model-scout@main` in CI to scan your repository for pinned model IDs, write a Markdown table to the workflow step summary, and fail the build if a pinned model is past its retirement date:

```yaml
name: Audit pinned LLM models
on:
  pull_request:
  schedule:
    - cron: "0 9 * * 1"

jobs:
  model-scout:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: battlettt/model-scout@main
        with:
          path: "."
          fail-on-retired: "true"
          live: "false"
```

### Action inputs

| Input | Default | Description |
| --- | --- | --- |
| `path` | `.` | File or directory (or space-separated paths) to scan |
| `fail-on-retired` | `true` | Fail the step when any pinned model is past its retirement date |
| `fail-on-retiring` | `false` | Fail the step when any pinned model is retired or scheduled to retire |
| `live` | `false` | Fetch live OpenRouter pricing to compare against the snapshot |
| `catalog` | `""` | Optional path to a custom `catalog.json` |

### Action outputs

- `retired-count`: Number of retired pinned models found
- `retiring-count`: Number of scheduled-to-retire pinned models found
- `total-found`: Total pinned catalog model occurrences found
- `report-json`: Full JSON check report

## Web App

Open `index.html` directly in a browser or serve the repo root:

```bash
python3 -m http.server 8000
```

## Development and Testing

```bash
npm run check
npm test
```

No build step and no external runtime dependencies. All ranking math, cost math, robustness checks, and snippet builders live in `app.js` and are reused directly by `lib/engine.mjs`, `bin/model-scout.mjs`, `bin/model-scout-mcp.mjs`, and `bin/action-run.mjs`.
