# Relief table

## Concept

Choosing a model is a question of what you care about. The first screen is a carved topographic board on a wooden survey table. Each point on the triangle is a mix of three priorities. The ranking engine in `app.js` names the winner. Height is that winner's lead: decisive ground is a high plateau, disputed ground is a valley, and borders read as river cuts between stacked boards.

The visitor walks a pin. Crossing a border changes the flag. A taut string shows the shortest path to the nearest border and who takes over. Constraints are switches on the table edge. Turning one on sinks ruled-out land and raises the water.

Material: tinted card stock, matte board, one warm lamp from the upper left, a still water plane. The visitor drags the pin, tilts the table, or pulls the current winner from the market.

## Engine

`territoryGrid` scores a barycentric mesh with `rankModels`. Default resolution is 60. The worker loads `app.js`. The 3D table and the 2D fallback both draw filled mesh triangles, not discs. Contours come from marching the lead across mesh edges. `refineBorder` binary-searches a crossing with the real ranker.

Live: every winner, height, flood and border distance is computed in the page. Nothing on the table is recorded or simulated.

Pull the winner removes that model from the candidate list and re-ranks. If another model still meets every constraint, the plate is marked held. If nothing remains, it stays broken.

## Limits

Quality and speed are editorial. The table shows three factors at a time. A coarse fallback grid is used only if the worker cannot start. Catalog count is read from `catalog.json`.

## Build and serve

```
python -m http.server 8765
```

`node tools/publish_site.mjs <folder>` copies every site file, including `three.module.min.js`, and verifies hashes.

## Tool improvement

`model-scout map` prints the territory map and can write SVG. Recommend and MCP include distance to the nearest border.
