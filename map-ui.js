/* Territory instrument: 3D relief table, with a filled 2D survey as fallback. */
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
  var reduceMotion = false;
  var walking = false;
  var relief = null;
  var use3d = false;
  var dragPin = false;
  var dragOrbit = false;
  var lastPtr = null;
  var pulledName = "";

  function $(id) { return document.getElementById(id); }
  function token(name) {
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  }
  function engine() { return window.ModelScoutEngine || S; }
  function profileNow() { return window.ModelScoutProfile ? window.ModelScoutProfile() : null; }
  function modelsNow() { return window.ModelScoutModels ? window.ModelScoutModels() : []; }
  function nowNow() { return window.ModelScoutNow ? window.ModelScoutNow() : new Date(); }

  var VIEW_OF = {
    "": "map", "#": "map", "#survey": "map",
    "#profile-section": "needs", "#results": "board", "#chat": "chat",
    "#playbook": "playbook", "#market": "market", "#hf-radar-box": "market",
    "#switch": "switch", "#about": "about", "#h2h": "board"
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
    if (view === "map" && relief && relief.ok) {
      relief.resize();
      relief.start();
    } else if (relief) relief.stop();
    if (hash && view !== "map") {
      var el = document.getElementById(hash.replace(/^#/, ""));
      if (el && el.scrollIntoView) el.scrollIntoView({ block: "start" });
    }
  }

  function applyHash() { setView(viewFromHash(location.hash || ""), location.hash || ""); }

  function landColors() {
    return [token("--land-1"), token("--land-2"), token("--land-3"), token("--land-4"),
      token("--land-5"), token("--land-6"), token("--land-7"), token("--land-8")];
  }
  function colorFor(id, ids) {
    var i = ids.indexOf(id);
    return landColors()[(i < 0 ? 0 : i) % 8];
  }
  function escapeHtml(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (ch) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch];
    });
  }

  function draw2d(canvas, g, mark) {
    if (!canvas || !g || !S) return;
    var w = Math.max(260, canvas.clientWidth || 640);
    var h = Math.max(280, canvas.clientHeight || 420);
    var dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.floor(w * dpr);
    canvas.height = Math.floor(h * dpr);
    var ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    var pad = 36;
    var scale = Math.min(w - pad * 2, (h - pad * 2) / (Math.sqrt(3) / 2));
    var ox = (w - scale) / 2, oy = h - pad;
    function X(x) { return ox + x * scale; }
    function Y(y) { return oy - y * scale; }
    ctx.fillStyle = token("--map-paper");
    ctx.fillRect(0, 0, w, h);
    var ids = Object.keys(g.winners).sort(function (a, b) { return g.winners[b] - g.winners[a]; });
    S.meshTriangles(g).forEach(function (tri) {
      var win = S.majorityWinner(tri);
      ctx.beginPath();
      ctx.moveTo(X(tri[0].x), Y(tri[0].y));
      ctx.lineTo(X(tri[1].x), Y(tri[1].y));
      ctx.lineTo(X(tri[2].x), Y(tri[2].y));
      ctx.closePath();
      ctx.fillStyle = win.flooded ? token("--map-sea") : colorFor(win.winnerId, ids);
      ctx.globalAlpha = win.flooded ? 0.8 : 0.55 + 0.4 * Math.min(1, (win.margin || 0) / 12);
      ctx.fill();
    });
    ctx.globalAlpha = 1;
    ctx.strokeStyle = token("--map-contour");
    ctx.lineWidth = 1;
    [2, 5, 9].forEach(function (level) {
      S.contourLines(g, level).forEach(function (seg) {
        ctx.beginPath();
        ctx.moveTo(X(seg[0].x), Y(seg[0].y));
        ctx.lineTo(X(seg[1].x), Y(seg[1].y));
        ctx.stroke();
      });
    });
    var corners = [[1, 0, 0], [0, 1, 0], [0, 0, 1]].map(function (b) { return S.baryToXY(b); });
    ctx.strokeStyle = token("--text");
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(X(corners[0].x), Y(corners[0].y));
    ctx.lineTo(X(corners[1].x), Y(corners[1].y));
    ctx.lineTo(X(corners[2].x), Y(corners[2].y));
    ctx.closePath();
    ctx.stroke();
    ctx.fillStyle = token("--text");
    ctx.font = "600 13px sans-serif";
    ctx.textAlign = "center";
    ctx.fillText(g.axisLabels[0], X(corners[0].x), Y(corners[0].y) + 18);
    ctx.fillText(g.axisLabels[1], X(corners[1].x), Y(corners[1].y) + 18);
    ctx.fillText(g.axisLabels[2], X(corners[2].x), Y(corners[2].y) - 10);
    placeLabels2d(ctx, g, X, Y);
    if (mark) {
      var xy = S.baryToXY(mark);
      ctx.fillStyle = token("--accent");
      ctx.beginPath();
      ctx.arc(X(xy.x), Y(xy.y), 6, 0, Math.PI * 2);
      ctx.fill();
    }
    canvas._layout = { X: X, Y: Y, scale: scale, ox: ox, oy: oy };
  }

  function placeLabels2d(ctx, g, X, Y) {
    var placed = [];
    ctx.font = "600 12px sans-serif";
    ctx.textAlign = "center";
    g.labels.forEach(function (lb) {
      if (lb.cells < 6) return;
      var x = X(lb.x), y = Y(lb.y);
      var tw = ctx.measureText(lb.name).width;
      var box = { x: x - tw / 2, y: y - 8, w: tw, h: 14 };
      var hit = placed.some(function (p) {
        return !(box.x + box.w < p.x || p.x + p.w < box.x || box.y + box.h < p.y || p.y + p.h < box.y);
      });
      if (hit) return;
      placed.push(box);
      ctx.fillStyle = token("--text");
      ctx.fillText(lb.name, x, y);
    });
  }

  function paintLabels3d() {
    var box = $("map-labels");
    if (!box || !grid || !relief || !relief.ok) return;
    var canvas = $("map-canvas");
    var rect = canvas.getBoundingClientRect();
    var ids = Object.keys(grid.winners);
    box.innerHTML = "";
    var placed = [];
    grid.labels.forEach(function (lb) {
      if (lb.cells < (window.innerWidth < 500 ? 40 : 24)) return;
      var v = new relief.THREE.Vector3(lb.x, 0.12, -lb.y);
      v.project(relief.camera);
      var x = (v.x * 0.5 + 0.5) * rect.width;
      var y = (-v.y * 0.5 + 0.5) * rect.height;
      var hit = placed.some(function (p) { return Math.abs(p.x - x) < 140 && Math.abs(p.y - y) < 32; });
      if (hit) return;
      var el = document.createElement("span");
      el.className = "land-name";
      el.textContent = lb.name;
      var size = Math.max(12, Math.min(18, 10 + Math.sqrt(lb.cells)));
      el.style.fontSize = size + "px";
      el.style.left = x + "px";
      el.style.top = y + "px";
      box.appendChild(el);
      placed.push({ x: x, y: y });
    });
    grid.axisLabels.forEach(function (name, i) {
      var bary = i === 0 ? [1, 0, 0] : i === 1 ? [0, 1, 0] : [0, 0, 1];
      var xy = S.baryToXY(bary);
      var v = new relief.THREE.Vector3(xy.x, 0.02, -xy.y);
      v.project(relief.camera);
      var el = document.createElement("span");
      el.className = "corner-post";
      el.textContent = name;
      el.style.left = ((v.x * 0.5 + 0.5) * rect.width) + "px";
      el.style.top = ((-v.y * 0.5 + 0.5) * rect.height) + "px";
      box.appendChild(el);
    });
    if (relief.pin.userData.name) {
      var pv = relief.pin.position.clone();
      pv.y += 0.28;
      pv.project(relief.camera);
      var flag = document.createElement("span");
      flag.className = "pin-flag";
      flag.textContent = relief.pin.userData.name;
      flag.style.left = ((pv.x * 0.5 + 0.5) * rect.width) + "px";
      flag.style.top = ((-pv.y * 0.5 + 0.5) * rect.height) + "px";
      box.appendChild(flag);
    }
  }

  function paint() {
    var canvas = $("map-canvas");
    if (!grid || !S) return;
    if (use3d && relief && relief.ok) {
      relief.setPin(marker, S, lastWinnerName(S.nearestCell(grid, marker).winnerId));
      var wts = S.mapWeights(S.computeWeights(profileNow() || {}), axes, marker);
      var bd = S.borderDistance(grid, wts);
      if (bd && bd.challengerId) {
        var here = S.baryFromWeights(wts, axes);
        var target = null, best = Infinity;
        grid.cells.forEach(function (c) {
          if (c.winnerId === bd.winnerId) return;
          var dx = c.x - S.baryToXY(here).x, dy = c.y - S.baryToXY(here).y;
          var d = dx * dx + dy * dy;
          if (d < best) { best = d; target = c.bary; }
        });
        relief.setString(here, target, S);
      } else relief.setString(null, null, S);
      paintLabels3d();
    } else {
      draw2d(canvas, grid, marker);
    }
    var table = $("map-table");
    if (table) {
      table.innerHTML = "<caption>Land held by each model on this survey</caption><thead><tr><th>Model</th><th>Cells</th></tr></thead><tbody>" +
        Object.keys(grid.winners).sort(function (a, b) { return grid.winners[b] - grid.winners[a]; }).map(function (id) {
          return "<tr><td>" + escapeHtml(lastWinnerName(id)) + "</td><td>" + grid.winners[id] + "</td></tr>";
        }).join("") + "</tbody>";
    }
  }

  function lastWinnerName(id) {
    var n = id || "";
    if (grid) grid.labels.forEach(function (lb) { if (lb.id === id) n = lb.name; });
    return n;
  }

  function fillCard(r) {
    var el = $("foil-a");
    if (!el) return;
    if (!r) { el.innerHTML = "<p>No model holds this ground.</p>"; return; }
    var m = r.model;
    el.innerHTML = "<p class=\"foil-rank\">#" + r.rank + "</p><h3>" + escapeHtml(m.model) + "</h3>" +
      "<p>" + escapeHtml(m.provider) + "</p>" +
      "<dl><div><dt>Score</dt><dd>" + r.total + "</dd></div>" +
      "<div><dt>Quality tier</dt><dd>" + (m.quality_tier != null ? m.quality_tier + " of 5" : "not rated") + "</dd></div>" +
      "<div><dt>Speed</dt><dd>" + escapeHtml(m.latency_class || "not rated") + "</dd></div>" +
      "<div><dt>Context</dt><dd>" + escapeHtml(S.fmtTokens(m.context_window)) + "</dd></div>" +
      "<div><dt>Price in / out</dt><dd>" + (m.input_price_per_mtok != null ? "$" + m.input_price_per_mtok + " / $" + m.output_price_per_mtok : "unverified") + "</dd></div>" +
      "<div><dt>Verified</dt><dd>" + escapeHtml(String(m.last_verified || "").slice(0, 10)) + "</dd></div></dl>" +
      "<p class=\"foil-src\">Source: " + escapeHtml(m.source && m.source.name ? m.source.name : "catalog") +
      ". Last verified " + escapeHtml(String(m.last_verified || "").slice(0, 10)) + ".</p>";
  }

  function report(profile, moved) {
    if (!S || !grid || !profile) return;
    var at = S.territoryAt(modelsNow(), profile, nowNow(), axes, marker);
    var w = S.mapWeights(S.computeWeights(profile), axes, marker);
    var bd = S.borderDistance(grid, w);
    var say = $("map-readout");
    var flip = $("map-flip");
    if (say) {
      say.textContent = (at.flooded ? "This ground is under water: no model passes the constraints. " :
        at.winnerName + " holds this point, leading by " + at.margin + " points. ") +
        (bd ? S.borderSentence(bd) : "");
    }
    if (flip) {
      if (moved && lastWinner && at.winnerId && lastWinner !== at.winnerId) {
        flip.textContent = "The pin crossed a border. " + lastWinnerName(lastWinner) + " gave way to " + at.winnerName + ".";
        if (relief && relief.ok) relief.markCross(marker, S);
      } else if (!moved) flip.textContent = "";
    }
    lastWinner = at.winnerId;
    fillCard(at.ranked && at.ranked[0]);
    paint();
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

  function requestGrid(profile, animate) {
    S = engine();
    if (!S || !profile) return;
    var models = modelsNow();
    if (!models.length) return;
    var key = S.mapCacheKey(models, profile, axes, S.MAP_RES_DEFAULT);
    if (cache[key]) {
      grid = cache[key];
      afterGrid(profile, animate);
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
      afterGrid(profile, animate);
    }
    if (worker) {
      worker.onmessage = function (ev) {
        var m = ev.data || {};
        if (m.type === "grid" && m.id === id) done(m.grid);
        if (m.type === "error") done(S.territoryGrid(payload.models, payload.profile, new Date(payload.now), { axes: payload.axes, res: payload.res }));
      };
      worker.onerror = function () {
        done(S.territoryGrid(payload.models, payload.profile, new Date(payload.now), { axes: payload.axes, res: payload.res }));
      };
      try { worker.postMessage(payload); return; } catch (e) { /* fall through */ }
    }
    done(S.territoryGrid(payload.models, payload.profile, new Date(payload.now), { axes: payload.axes, res: payload.res }));
  }

  function afterGrid(profile, animate) {
    var w = S.computeWeights(profile);
    if (!walking) marker = S.baryFromWeights(w, axes);
    if (use3d && relief && relief.ok) relief.setGrid(grid, S, !!animate && !reduceMotion);
    paint();
    report(profile, false);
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

  function pullWinner() {
    S = engine();
    var p = profileNow();
    if (!S || !p) return;
    if (window.Slowly) Slowly.state("broken", "The current winner is pulled from the market.");
    var at = S.territoryAt(modelsNow(), p, nowNow(), axes, marker);
    if (!at.winnerId) {
      if ($("map-flip")) $("map-flip").textContent = "Nothing holds this ground, so there is no winner to pull.";
      return;
    }
    pulledName = at.winnerName;
    if (window.ModelScoutPull) window.ModelScoutPull(at.winnerId);
    setTimeout(function () {
      var res = S.rankModels(modelsNow(), profileNow(), nowNow());
      if (res.ranked.length) {
        if (window.Slowly) Slowly.state("held", pulledName + " is out. " + res.ranked[0].model.model + " inherits the land.");
        if ($("map-flip")) $("map-flip").textContent = pulledName + " is out of the market. " + res.ranked[0].model.model + " inherits the land.";
      } else {
        if ($("map-flip")) $("map-flip").textContent = pulledName + " is out, and no remaining model meets every constraint.";
      }
    }, 60);
  }

  function bindTilt(el) {
    if (!el) return;
    el.addEventListener("pointermove", function (e) {
      if (reduceMotion) return;
      var r = el.getBoundingClientRect();
      var x = (e.clientX - r.left) / r.width - 0.5;
      var y = (e.clientY - r.top) / r.height - 0.5;
      el.style.transform = "rotateY(" + (x * 12).toFixed(2) + "deg) rotateX(" + (-y * 8).toFixed(2) + "deg)";
    });
    el.addEventListener("pointerleave", function () { el.style.transform = ""; });
  }

  function boot3d() {
    var canvas = $("map-canvas");
    if (!canvas || !window.ModelScoutRelief) return Promise.resolve(false);
    return import("./three.module.min.js").then(function (THREE) {
      relief = new window.ModelScoutRelief({ reduceMotion: reduceMotion });
      use3d = relief.mount(canvas, THREE);
      if (use3d) {
        canvas.classList.add("is-3d");
        relief.start();
        var stage = $("relief-stage");
        if (stage && window.IntersectionObserver) {
          new IntersectionObserver(function (ents) {
            if (ents[0].isIntersecting && document.body.getAttribute("data-view") === "map") relief.start();
            else relief.stop();
          }).observe(stage);
        }
      }
      return use3d;
    }).catch(function () { use3d = false; return false; });
  }

  function init() {
    S = engine();
    reduceMotion = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    applyHash();
    window.addEventListener("hashchange", applyHash);
    try { worker = new Worker("map-worker.js"); } catch (e) { worker = null; }

    var canvas = $("map-canvas");
    boot3d().then(function () {
      if (profileNow()) requestGrid(profileNow(), false);
    });

    if (canvas) {
      canvas.addEventListener("pointerdown", function (e) {
        canvas.setPointerCapture(e.pointerId);
        lastPtr = { x: e.clientX, y: e.clientY };
        if (use3d && relief && relief.ok) {
          if (relief.hitPin(e)) dragPin = true;
          else {
            var hit = relief.hitBoard(e, S);
            if (hit) { marker = hit; dragPin = true; applyMarkerWeights(); report(profileNow(), true); }
            else dragOrbit = true;
          }
        } else {
          dragPin = true;
          move2d(e);
        }
      });
      canvas.addEventListener("pointermove", function (e) {
        if (dragPin) {
          if (use3d && relief && relief.ok) {
            var hit = relief.hitBoard(e, S);
            if (hit) { marker = hit; applyMarkerWeights(); report(profileNow(), true); }
          } else move2d(e);
        } else if (dragOrbit && lastPtr && relief) {
          relief.orbitBy(e.clientX - lastPtr.x, e.clientY - lastPtr.y);
          lastPtr = { x: e.clientX, y: e.clientY };
          paintLabels3d();
        }
      });
      canvas.addEventListener("pointerup", function () { dragPin = false; dragOrbit = false; lastPtr = null; });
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
        report(profileNow(), true);
      });
    }

    function move2d(ev) {
      var L = canvas._layout;
      if (!L || !S) return;
      var rect = canvas.getBoundingClientRect();
      marker = S.xyToBary((ev.clientX - rect.left - L.ox) / L.scale, (L.oy - (ev.clientY - rect.top)) / L.scale);
      applyMarkerWeights();
      report(profileNow(), true);
    }

    ["weather-budget", "weather-context", "weather-local", "weather-zdr", "weather-tools", "weather-json", "weather-backup"].forEach(function (id) {
      if ($(id)) $(id).addEventListener("change", weatherEdited);
    });
    if ($("map-axes")) $("map-axes").addEventListener("change", function () {
      axes = $("map-axes").value.split(",");
      cache = {};
      requestGrid(profileNow(), true);
    });
    if ($("top-down")) $("top-down").addEventListener("click", function () {
      if (relief && relief.ok) {
        relief.setTopDown(!relief.topDown);
        $("top-down").setAttribute("aria-pressed", relief.topDown ? "true" : "false");
        paintLabels3d();
      }
    });
    bindTilt($("foil-a"));
    document.addEventListener("slowly-break", pullWinner);
    document.addEventListener("model-scout-ranked", function (ev) {
      S = engine();
      syncWeatherFromForm();
      if (!walking) requestGrid(ev.detail.profile, true);
      else report(ev.detail.profile, true);
    });
    window.addEventListener("resize", function () {
      if (relief && relief.ok) relief.resize();
      paint();
    });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
