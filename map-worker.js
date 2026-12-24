/* Territory grid worker. Loads the same engine as the page and scores every cell with rankModels. */
/* global importScripts, ModelScout */
importScripts("app.js");

self.onmessage = function (ev) {
  var msg = ev.data || {};
  if (msg.type !== "grid") return;
  try {
    var S = ModelScout;
    var grid = S.territoryGrid(msg.models, msg.profile, msg.now ? new Date(msg.now) : new Date(), {
      axes: msg.axes,
      res: msg.res
    });
    self.postMessage({ type: "grid", id: msg.id, key: msg.key, grid: grid });
  } catch (err) {
    self.postMessage({ type: "error", id: msg.id, message: String(err && err.message ? err.message : err) });
  }
};
