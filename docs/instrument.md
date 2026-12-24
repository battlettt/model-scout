# Territory map

## Concept

Choosing a model is a question of what you care about. The first screen is a scout's field survey of that space. Each point on the triangle is a mix of three priorities (quality, cost and speed by default). The ranking engine in `app.js` scores every catalog model at that mix and names the winner. Land is coloured by the holder. Relief is the score lead. Hatched cells are disputed ground, where the lead is one point or less. Constraints act as weather: when a model is ruled out, its land floods and another holder takes it.

The visitor walks a marker. When it crosses a border the page names the new winner and the mix that flipped it. The readout also gives the distance to the nearest border, which a ranked list cannot show.

Material: green-grey survey paper, inked contours, pencil names, a brass-orange pin. Desk-lamp light from the upper left is drawn as hatch density, not as a 3D scene. Walking the pin is the verb. Flooding is water over ruled land.

## Engine

`territoryGrid` builds a barycentric grid. For each cell it calls `mapWeights`, then `rankModels` with those hand-set weights. The other two factors keep the shares they have in the current profile. Tests sample cells and check that the map winner equals `rankModels` at the same weights.

The grid is computed in `map-worker.js` (which loads `app.js`) and cached by constraint key. Moving the marker does not rebuild the grid. Changing budget, privacy, context or tools does.

If the worker cannot start (some `file://` cases), the page computes the same grid on the main thread.

Live: every score, winner, flood and border distance is computed in the page from the catalog and the current profile. Nothing on the map is recorded or simulated.

## Limits

Quality tiers and speed classes are editorial, not benchmarks. The map shows three factors at a time; the other two stay at the profile shares. A coarse grid can miss a thin territory. Catalog count is read from `catalog.json`, never typed into the page.

## Build and serve

No bundler. From the repo root:

```
python -m http.server 8765
```

Open `index.html`. After editing `app.js` or `styles.css`, run `node tests/sync_embedded_catalog.js`.

`node tools/publish_site.mjs <folder>` copies the site files into that folder and checks hashes, the embedded catalog count, and references.

## Tool improvement

`model-scout map` and `model-scout scout map` print the territory map in the terminal (`--no-color` for plain glyphs) and `--svg` writes a sheet. `recommend`, the human CLI output, and MCP `recommend_model` include `borderDistance`.
