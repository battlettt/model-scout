/* Territory map UI. Draws the survey sheet from territoryGrid, which calls the real ranker. */
(function () {
  "use strict";
  if (typeof document === "undefined") return;

  var S = null;
  var cache = {};
  var worker = null;
  var job = 0;
  var grid = null;
  var axes = ["quality", "cost", "latency"];
  var marker = [1 / 3, 1 / 3, 1 / 3];
  var lastWinner = null;
  var hover = null;
  var face = [];
  var reduceMotion = false;
  var viewReady = false;
  var walking = false;

  function $(id) { return document.getElementById(id); }
  function token(name) {
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  }
  function engine() {
    if (S) return S;
    return window.ModelScoutEngine || null;
  }

  var VIEW_OF = {
    "": "map",
    "#": "map",
    "#survey": "map",
    "#profile-section": "needs",
    "#results": "board",
    "#chat": "chat",
    "#playbook": "playbook",
    "#market": "market",
    "#hf-radar-box": "market",
    "#switch": "switch",
    "#about": "about",
    "#h2h": "board"
  };

  function viewFromHash(hash) {
    if (!hash || hash === "#") return "map";
    if (VIEW_OF[hash]) return VIEW_OF[hash];
    if (hash.indexOf("#card-") === 0) return "board";
    return "map";
  }

  function setView(view, hash) {
    document.body.setAttribute("data-view", view);
    var survey = $("survey");
    if (survey) survey.hidden = view !== "map";
    Array.prototype.forEach.call(document.querySelectorAll("main > .block"), function (sec) {
      var id = sec.id;
      var show = (view === "needs" && id === "profile-section") ||
        (view === "board" && id === "results") ||
        (view === "chat" && id === "chat") ||
        (view === "playbook" && id === "playbook") ||
        (view === "market" && id === "market") ||
        (view === "switch" && id === "switch") ||
        (view === "about" && id === "about");
      sec.hidden = !show;
    });
    Array.prototype.forEach.call(document.querySelectorAll(".sections a"), function (a) {
      var on = viewFromHash(a.getAttribute("href")) === view;
      if (on) a.setAttribute("aria-current", "page");
      else a.removeAttribute("aria-current");
    });
    var mapLink = $("map-link");
    if (mapLink) {
      if (view === "map") mapLink.setAttribute("aria-current", "page");
      else mapLink.removeAttribute("aria-current");
    }
    if (hash && view !== "map") {
      var el = document.getElementById(hash.replace(/^#/, ""));
      if (el && el.scrollIntoView) el.scrollIntoView({ block: "start" });
    }
  }

  function applyHash() {
    var hash = location.hash || "";
    setView(viewFromHash(hash), hash);
  }

  function landColors() {
    return [token("--land-1"), token("--land-2"), token("--land-3"), token("--land-4"),
      token("--land-5"), token("--land-6"), token("--land-7"), token("--land-8")];
  }

  function colorFor(id, ids) {
    var i = ids.indexOf(id);
    return landColors()[(i < 0 ? 0 : i) % 8];
  }

  function canvasSize(canvas) {
    var w = Math.max(260, Math.floor(canvas.clientWidth || canvas.parentNode.clientWidth));
    var h = Math.max(300, Math.floor(Math.min(w * 0.92, Math.max(340, window.innerHeight - 280))));
    var dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.floor(w * dpr);
    canvas.height = Math.floor(h * dpr);
    canvas.style.height = h + "px";
    return { w: w, h: h, dpr: dpr };
  }

  function layout(size) {
    var padX = 48, padTop = 28, padBot = 36;
    var scale = Math.min(size.w - padX * 2, (size.h - padTop - padBot) / (Math.sqrt(3) / 2));
    var ox = (size.w - scale) / 2;
    var oy = size.h - padBot;
    return {
      scale: scale, ox: ox, oy: oy,
      X: function (x) { return ox + x * scale; },
      Y: function (y) { return oy - y * scale; }
    };
  }

  function draw(canvas, g, mark) {
    if (!canvas || !g) return;
    var size = canvasSize(canvas);
    var ctx = canvas.getContext("2d");
    ctx.setTransform(size.dpr, 0, 0, size.dpr, 0, 0);
    var L = layout(size);
    var paper = token("--map-paper");
    var ink = token("--text");
    var sea = token("--map-sea");
    var contour = token("--map-contour");
    ctx.fillStyle = paper;
    ctx.fillRect(0, 0, size.w, size.h);

    var ids = Object.keys(g.winners).sort(function (a, b) { return g.winners[b] - g.winners[a]; });
    var r = L.scale / g.res * 1.18;

    g.cells.forEach(function (c) {
      ctx.beginPath();
      ctx.arc(L.X(c.x), L.Y(c.y), r, 0, Math.PI * 2);
      if (c.flooded) {
        ctx.fillStyle = sea;
        ctx.globalAlpha = 0.85;
      } else {
        ctx.fillStyle = colorFor(c.winnerId, ids);
        ctx.globalAlpha = 0.42 + 0.5 * Math.min(1, (c.margin || 0) / 10);
      }
      ctx.fill();
    });
    ctx.globalAlpha = 1;

    // Contour relief: rings where the lead crosses 2, 5 and 9 points.
    [2, 5, 9].forEach(function (level, li) {
      ctx.strokeStyle = contour;
      ctx.globalAlpha = 0.28 + li * 0.08;
      ctx.lineWidth = 1;
      g.cells.forEach(function (c) {
        if (c.flooded || c.margin < level) return;
        var near = false;
        g.cells.forEach(function (d) {
          if (near || d.winnerId !== c.winnerId) return;
          var dx = d.x - c.x, dy = d.y - c.y;
          if (dx * dx + dy * dy < (1.6 / g.res) * (1.6 / g.res) && d.margin < level) near = true;
        });
        if (!near) return;
        ctx.beginPath();
        ctx.arc(L.X(c.x), L.Y(c.y), r * 0.55, 0, Math.PI * 2);
        ctx.stroke();
      });
    });
    ctx.globalAlpha = 1;

    // Disputed hatch
    ctx.strokeStyle = ink;
    ctx.lineWidth = 1;
    g.cells.forEach(function (c) {
      if (!c.disputed) return;
      var x = L.X(c.x), y = L.Y(c.y);
      ctx.beginPath();
      ctx.moveTo(x - 3, y + 3);
      ctx.lineTo(x + 3, y - 3);
      ctx.stroke();
    });

    // Triangle border
    var corners = [[1, 0, 0], [0, 1, 0], [0, 0, 1]].map(function (b) { return S.baryToXY(b); });
    ctx.strokeStyle = ink;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(L.X(corners[0].x), L.Y(corners[0].y));
    ctx.lineTo(L.X(corners[1].x), L.Y(corners[1].y));
    ctx.lineTo(L.X(corners[2].x), L.Y(corners[2].y));
    ctx.closePath();
    ctx.stroke();

    ctx.fillStyle = ink;
    ctx.font = "600 13px " + token("--font-sans") || "sans-serif";
    ctx.textAlign = "center";
    ctx.textAlign = "right";
    ctx.fillText(g.axisLabels[0], L.X(corners[0].x) - 6, L.Y(corners[0].y) + 18);
    ctx.textAlign = "left";
    ctx.fillText(g.axisLabels[1], L.X(corners[1].x) + 6, L.Y(corners[1].y) + 18);
    ctx.textAlign = "center";
    ctx.fillText(g.axisLabels[2], L.X(corners[2].x), L.Y(corners[2].y) - 10);

    placeLabels(ctx, g, L, ink, size);

    // Scale bar: one tenth of the triangle side.
    ctx.strokeStyle = ink;
    ctx.beginPath();
    ctx.moveTo(12, 16);
    ctx.lineTo(12 + L.scale * 0.1, 16);
    ctx.stroke();
    ctx.font = "12px " + (token("--font-mono") || "monospace");
    ctx.textAlign = "left";
    ctx.fillText("10% of a side", 12, 32);

    // Marker
    if (mark) {
      var xy = S.baryToXY(mark);
      var mx = L.X(xy.x), my = L.Y(xy.y);
      ctx.fillStyle = token("--accent");
      ctx.beginPath();
      ctx.moveTo(mx, my - 14);
      ctx.lineTo(mx + 9, my + 8);
      ctx.lineTo(mx - 9, my + 8);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = ink;
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(mx, my, 3, 0, Math.PI * 2);
      ctx.fillStyle = token("--on-accent");
      ctx.fill();
    }

    drawInset(g, ids);
    drawLegend(g, ids);
    canvas._layout = L;
    canvas._size = size;
  }

  function placeLabels(ctx, g, L, ink, size) {
    var placed = [];
    ctx.font = "600 12px " + (token("--font-sans") || "sans-serif");
    ctx.textAlign = "center";
    ctx.fillStyle = ink;
    g.labels.forEach(function (lb) {
      if (lb.cells < 4) return;
      var x = L.X(lb.x), y = L.Y(lb.y);
      y = Math.max(48, Math.min(size.h - 28, y));
      x = Math.max(40, Math.min(size.w - 40, x));
      var w = ctx.measureText(lb.name).width;
      var box = { x: x - w / 2 - 3, y: y - 8, w: w + 6, h: 16 };
      var hit = placed.some(function (p) {
        return !(box.x + box.w < p.x || p.x + p.w < box.x || box.y + box.h < p.y || p.y + p.h < box.y);
      });
      var tries = 0;
      while (hit && tries < 8) {
        y += (tries % 2 ? -1 : 1) * 12;
        box.y = y - 8;
        hit = placed.some(function (p) {
          return !(box.x + box.w < p.x || p.x + p.w < box.x || box.y + box.h < p.y || p.y + p.h < box.y);
        });
        tries++;
      }
      if (hit) return;
      placed.push(box);
      ctx.fillStyle = token("--map-paper");
      ctx.fillRect(box.x, box.y, box.w, box.h);
      ctx.fillStyle = ink;
      ctx.fillText(lb.name, x, y + 4);
    });
  }

  function drawInset(g, ids) {
    var c = $("map-inset");
    if (!c) return;
    var ctx = c.getContext("2d");
    var dpr = Math.min(2, window.devicePixelRatio || 1);
    c.width = 120 * dpr; c.height = 110 * dpr;
    c.style.width = "120px"; c.style.height = "110px";
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = token("--map-paper");
    ctx.fillRect(0, 0, 120, 110);
    var scale = 78, ox = 21, oy = 92;
    g.cells.forEach(function (cell) {
      ctx.fillStyle = cell.flooded ? token("--map-sea") : colorFor(cell.winnerId, ids);
      ctx.fillRect(ox + cell.x * scale, oy - cell.y * scale, 2.2, 2.2);
    });
    ctx.strokeStyle = token("--text");
    ctx.strokeRect(8, 8, 104, 94);
    ctx.fillStyle = token("--muted");
    ctx.font = "12px sans-serif";
    ctx.fillText("Inset", 12, 20);
  }

  function drawLegend(g, ids) {
    var box = $("map-legend");
    if (!box) return;
    box.innerHTML = ids.map(function (id) {
      var name = id;
      g.labels.forEach(function (lb) { if (lb.id === id) name = lb.name; });
      return '<li><span class="swatch" style="background:' + colorFor(id, ids) + '"></span>' +
        escapeHtml(name) + " <span class=\"muted\">" + g.winners[id] + "</span></li>";
    }).join("") +
      '<li><span class="swatch sea"></span>Flooded</li>' +
      '<li><span class="swatch disputed"></span>Disputed</li>';
  }

  function escapeHtml(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (ch) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch];
    });
  }

  function profileNow() {
    return window.ModelScoutProfile ? window.ModelScoutProfile() : null;
  }
  function modelsNow() {
    return window.ModelScoutModels ? window.ModelScoutModels() : [];
  }
  function nowNow() {
    return window.ModelScoutNow ? window.ModelScoutNow() : new Date();
  }

  function requestGrid(profile) {
    S = engine();
    if (!S || !profile) return;
    var models = modelsNow();
    if (!models.length) return;
    var key = S.mapCacheKey(models, profile, axes, S.MAP_RES_DEFAULT);
    if (cache[key]) {
      grid = cache[key];
      afterGrid(profile);
      return;
    }
    var id = ++job;
    var payload = {
      type: "grid", id: id, key: key, models: models, profile: profile,
      now: nowNow().toISOString(), axes: axes, res: S.MAP_RES_DEFAULT
    };
    function done(g) {
      if (id !== job) return;
      cache[key] = g;
      grid = g;
      afterGrid(profile);
    }
    if (worker) {
      worker.onmessage = function (ev) {
        var m = ev.data || {};
        if (m.type === "grid" && m.id === id) done(m.grid);
        if (m.type === "error") computeHere(payload, done);
      };
      worker.onerror = function () { computeHere(payload, done); };
      try { worker.postMessage(payload); return; } catch (e) { computeHere(payload, done); }
    } else computeHere(payload, done);
  }

  function computeHere(payload, done) {
    var g = S.territoryGrid(payload.models, payload.profile, new Date(payload.now), { axes: payload.axes, res: payload.res });
    done(g);
  }

  function afterGrid(profile) {
    var w = S.computeWeights(profile);
    marker = S.baryFromWeights(w, axes);
    paint();
    report(profile, false);
  }

  function paint() {
    var canvas = $("map-canvas");
    if (canvas && grid && S) draw(canvas, grid, marker);
    var table = $("map-table");
    if (table && grid) {
      var ids = Object.keys(grid.winners);
      table.innerHTML = "<caption>Land held by each model on this survey</caption><thead><tr><th>Model</th><th>Cells</th></tr></thead><tbody>" +
        ids.sort(function (a, b) { return grid.winners[b] - grid.winners[a]; }).map(function (id) {
          var name = id;
          grid.labels.forEach(function (lb) { if (lb.id === id) name = lb.name; });
          return "<tr><td>" + escapeHtml(name) + "</td><td>" + grid.winners[id] + "</td></tr>";
        }).join("") + "</tbody>";
    }
  }

  function report(profile, moved) {
    if (!S || !grid) return;
    var w = S.mapWeights(S.computeWeights(profile), axes, marker);
    var at = S.territoryAt(modelsNow(), profile, nowNow(), axes, marker);
    var bd = S.borderDistance(grid, w);
    var say = $("map-readout");
    var flip = $("map-flip");
    if (say) {
      var bits = [];
      bits.push(at.flooded ? "This ground is flooded: no model passes the constraints." :
        at.winnerName + " holds this point, leading by " + at.margin + " points.");
      bits.push("Mix: " + axes.map(function (k, i) { return S.MAP_LABELS[k] + " " + Math.round(marker[i] * 100) + "%"; }).join(", ") + ".");
      if (bd) bits.push(S.borderSentence(bd));
      say.textContent = bits.join(" ");
    }
    if (flip) {
      if (moved && lastWinner && at.winnerId && lastWinner !== at.winnerId) {
        flip.textContent = "The winner changed from " + lastWinnerName(lastWinner) + " to " + at.winnerName +
          ". The mix crossed a border: " + axes.map(function (k, i) { return S.MAP_LABELS[k] + " " + Math.round(marker[i] * 100) + "%"; }).join(", ") + ".";
      } else if (moved && lastWinner && at.flooded) {
        flip.textContent = "The marker entered flooded ground. The previous holder was " + lastWinnerName(lastWinner) + ".";
      } else if (!moved) {
        flip.textContent = "";
      }
    }
    lastWinner = at.winnerId;
    fillFacePick(at.ranked || []);
    updateCards(at);
    var tag = $("map-tag");
    if (tag) tag.setAttribute("kind", "live");
  }

  function fillFacePick(ranked) {
    var sel = $("face-pick");
    if (!sel) return;
    var keep = face[1] || "";
    sel.innerHTML = '<option value="">Runner-up on this ground</option>' + ranked.map(function (r) {
      return '<option value="' + escapeHtml(r.model.id) + '">' + escapeHtml(r.model.model) + "</option>";
    }).join("");
    if (keep) sel.value = keep;
  }

  function lastWinnerName(id) {
    var n = id;
    if (grid) grid.labels.forEach(function (lb) { if (lb.id === id) n = lb.name; });
    return n;
  }

  function updateCards(at) {
    var ranked = at.ranked || [];
    fillFoil($("foil-a"), ranked[0], 0);
    var other = ranked[1] || null;
    if (face[1] && face[1] !== (ranked[0] && ranked[0].model.id)) {
      ranked.forEach(function (r) { if (r.model.id === face[1]) other = r; });
    }
    fillFoil($("foil-b"), other, 1);
  }

  function fillFoil(el, r, slot) {
    if (!el) return;
    if (!r) { el.innerHTML = "<p>No second model on this ground.</p>"; return; }
    var m = r.model;
    el.innerHTML = '<p class="foil-rank">#' + r.rank + "</p><h3>" + escapeHtml(m.model) + "</h3>" +
      "<p>" + escapeHtml(m.provider) + "</p>" +
      "<dl><div><dt>Score</dt><dd>" + r.total + "</dd></div>" +
      "<div><dt>Quality tier</dt><dd>" + (m.quality_tier != null ? m.quality_tier + " of 5" : "not rated") + "</dd></div>" +
      "<div><dt>Speed</dt><dd>" + escapeHtml(m.latency_class || "not rated") + "</dd></div>" +
      "<div><dt>Context</dt><dd>" + escapeHtml(S.fmtTokens(m.context_window)) + "</dd></div>" +
      "<div><dt>Price in / out</dt><dd>" + (m.input_price_per_mtok != null ? "$" + m.input_price_per_mtok + " / $" + m.output_price_per_mtok : "unverified") + "</dd></div>" +
      "<div><dt>Verified</dt><dd>" + escapeHtml(String(m.last_verified || "").slice(0, 10)) + "</dd></div></dl>" +
      '<p class="foil-src">Source: ' + escapeHtml(m.source && m.source.name ? m.source.name : "catalog") + "</p>";
    el.setAttribute("data-id", m.id);
    face[slot] = m.id;
  }

  function setMarkerFromEvent(canvas, ev) {
    var L = canvas._layout, size = canvas._size;
    if (!L || !size) return;
    var rect = canvas.getBoundingClientRect();
    var x = (ev.clientX - rect.left);
    var y = (ev.clientY - rect.top);
    var ux = (x - L.ox) / L.scale;
    var uy = (L.oy - y) / L.scale;
    marker = S.xyToBary(ux, uy);
    applyMarkerWeights();
    paint();
    report(profileNow(), true);
  }

  function applyMarkerWeights() {
    if (!window.ModelScoutSetWeights || !S) return;
    var p = profileNow();
    if (!p) return;
    var w = S.mapWeights(S.computeWeights(p), axes, marker);
    var pct = {};
    S.FACTORS.forEach(function (k) { pct[k] = Math.round(w[k] * 1000) / 10; });
    walking = true;
    window.ModelScoutSetWeights(pct);
    walking = false;
  }

  function bindTilt(el) {
    if (!el) return;
    el.addEventListener("pointermove", function (e) {
      if (reduceMotion) return;
      var r = el.getBoundingClientRect();
      var x = (e.clientX - r.left) / r.width - 0.5;
      var y = (e.clientY - r.top) / r.height - 0.5;
      el.style.transform = "rotateY(" + (x * 14).toFixed(2) + "deg) rotateX(" + (-y * 10).toFixed(2) + "deg)";
      el.style.setProperty("--foil-x", ((x + 0.5) * 100).toFixed(1) + "%");
      el.style.setProperty("--foil-y", ((y + 0.5) * 100).toFixed(1) + "%");
    });
    el.addEventListener("pointerleave", function () {
      el.style.transform = "";
    });
  }

  function syncWeatherFromForm() {
    var b = $("weather-budget"), c = $("weather-context");
    if (b && $("budget")) b.value = $("budget").value;
    if (c && $("context-need")) c.value = $("context-need").value;
    [["weather-local", "local-only"], ["weather-zdr", "need-zdr"], ["weather-tools", "need-tools"],
      ["weather-json", "need-json"], ["weather-backup", "need-backup"]].forEach(function (pair) {
      if ($(pair[0]) && $(pair[1])) $(pair[0]).checked = $(pair[1]).checked;
    });
  }

  function weatherEdited() {
    if ($("weather-budget") && $("budget")) $("budget").value = $("weather-budget").value;
    if ($("weather-context") && $("context-need")) $("context-need").value = $("weather-context").value;
    [["weather-local", "local-only"], ["weather-zdr", "need-zdr"], ["weather-tools", "need-tools"],
      ["weather-json", "need-json"], ["weather-backup", "need-backup"]].forEach(function (pair) {
      if ($(pair[0]) && $(pair[1])) $(pair[1]).checked = $(pair[0]).checked;
    });
    var form = $("profile");
    if (form) form.dispatchEvent(new Event("change", { bubbles: true }));
  }

  function raiseSea() {
    if (window.Slowly) Slowly.state("broken", "The sea is rising over the survey.");
    if ($("local-only")) $("local-only").checked = true;
    if ($("need-tools")) $("need-tools").checked = true;
    if ($("need-json")) $("need-json").checked = true;
    if ($("need-reasoning")) $("need-reasoning").checked = true;
    if ($("quality")) $("quality").value = "frontier";
    if ($("budget")) $("budget").value = "0.2";
    if ($("monthly-cap")) $("monthly-cap").value = "5";
    if ($("context-need")) $("context-need").value = "1000000";
    var form = $("profile");
    if (form) form.dispatchEvent(new Event("change", { bubbles: true }));
    setTimeout(function () {
      var p = profileNow();
      var models = modelsNow();
      if (!S || !p) return;
      var res = S.rankModels(models, p, nowNow());
      if (res.ranked.length) {
        if (window.Slowly) Slowly.state("held", "A model still holds land after the sea rose: " + res.ranked[0].model.model + ".");
      }
    }, 50);
  }

  function bootWorker() {
    try {
      worker = new Worker("map-worker.js");
    } catch (e) {
      worker = null;
    }
  }

  function exposeEngine() {
    // app.js does not export to window. Re-read by evaluating the same file is not allowed.
    // The ranked event carries the live profile; engine functions are copied onto window by a small hook.
  }

  function init() {
    S = engine();
    if (!S) {
      // Fallback: load engine functions from the same global the worker uses, after a hidden import is impossible.
      // map-ui talks to hooks that app.js UI installs.
    }
    reduceMotion = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    document.body.setAttribute("data-view", viewFromHash(location.hash));
    applyHash();
    window.addEventListener("hashchange", applyHash);
    bootWorker();

    var canvas = $("map-canvas");
    if (canvas) {
      canvas.addEventListener("pointerdown", function (e) {
        canvas.setPointerCapture(e.pointerId);
        setMarkerFromEvent(canvas, e);
      });
      canvas.addEventListener("pointermove", function (e) {
        if (e.buttons) setMarkerFromEvent(canvas, e);
      });
      canvas.addEventListener("keydown", function (e) {
        var step = e.shiftKey ? 0.08 : 0.03;
        var a = marker[0], b = marker[1], c = marker[2];
        if (e.key === "ArrowLeft") { b = Math.max(0, b - step); a = 1 - b - c; }
        else if (e.key === "ArrowRight") { b = Math.min(1, b + step); a = 1 - b - c; }
        else if (e.key === "ArrowUp") { c = Math.min(1, c + step); a = 1 - b - c; }
        else if (e.key === "ArrowDown") { c = Math.max(0, c - step); a = 1 - b - c; }
        else return;
        e.preventDefault();
        if (a < 0) a = 0;
        var s = a + b + c;
        marker = [a / s, b / s, c / s];
        applyMarkerWeights();
        paint();
        report(profileNow(), true);
      });
    }
    ["weather-budget", "weather-context", "weather-local", "weather-zdr", "weather-tools", "weather-json", "weather-backup"].forEach(function (id) {
      if ($(id)) $(id).addEventListener("change", weatherEdited);
    });
    if ($("map-axes")) $("map-axes").addEventListener("change", function () {
      var v = $("map-axes").value.split(",");
      axes = v;
      cache = {};
      requestGrid(profileNow());
    });
    if ($("face-pick")) $("face-pick").addEventListener("change", function () {
      face[1] = $("face-pick").value || null;
      report(profileNow(), false);
    });
    bindTilt($("foil-a"));
    bindTilt($("foil-b"));
    document.addEventListener("slowly-break", raiseSea);
    document.addEventListener("model-scout-ranked", function (ev) {
      S = engine();
      syncWeatherFromForm();
      if (!walking) requestGrid(ev.detail.profile);
    else { walking = false; paint(); report(ev.detail.profile, true); }
    });
    window.addEventListener("resize", function () { paint(); });
    if (window.matchMedia) {
      window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", function () { paint(); });
    }
    viewReady = true;
    if (profileNow()) requestGrid(profileNow());
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
