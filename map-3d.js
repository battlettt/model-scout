/* The survey table: a relief model built from cut board, one stock per model.
   Height is the winner's lead over second place. Each terrace is the exact region where the
   lead passes a threshold, clipped out of the grid's triangles, so edges follow the real
   border instead of the grid. Uses vendored three.js r170. */
(function (root) {
  "use strict";

  var W = 10;                                   // the triangle's side in table units
  var STEP = 0.17;                              // thickness of one sheet of board
  var LEVELS = [0, 1, 2.2, 3.6, 5.2, 7, 9, 11.5, 14.5, 18];   // lead, in points, where each sheet starts
  var STOCK = ["#3f7253", "#c8873a", "#41658a", "#a8503f", "#8b9651", "#74506f", "#3b807f", "#c4a467"];
  var CORE = "#efe5cf";                         // the pale core you see on a cut edge
  var H3 = Math.sqrt(3) / 2;

  function Relief(opts) {
    this.ok = false;
    this.reduce = !!(opts && opts.reduceMotion);
    this.orbit = { theta: -0.16, phi: 0.62 };
    this.topDown = false;
    this.running = false;
    this.dirty = true;
    this.tint = {};
    this.lands = {};
    this.anim = null;
  }
  var P = Relief.prototype;

  function wx(x) { return (x - 0.5) * W; }
  function wz(y) { return -(y - H3 / 3) * W; }
  function noise(seed) { var s = seed; return function () { s = (s * 16807) % 2147483647; return s / 2147483647; }; }

  P.canvasTexture = function (w, h, draw, repeat) {
    var c = document.createElement("canvas"); c.width = w; c.height = h;
    draw(c.getContext("2d"), w, h);
    var t = new this.THREE.CanvasTexture(c);
    t.colorSpace = this.THREE.SRGBColorSpace;
    t.anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
    if (repeat) t.wrapS = t.wrapT = this.THREE.RepeatWrapping;
    return t;
  };

  function drawWood(g, w, h) {
    var r = noise(77), planks = 4, i, k, x, y;
    for (i = 0; i < planks; i++) {
      var x0 = i * w / planks, pw = w / planks;
      g.fillStyle = "hsl(" + (24 + r() * 5) + " 34% " + (25 + r() * 6) + "%)"; g.fillRect(x0, 0, pw, h);
      g.save(); g.beginPath(); g.rect(x0, 0, pw, h); g.clip();
      var cx = x0 + pw * (0.2 + r() * 0.6), ph = r() * 6;
      for (k = 0; k < 90; k++) {
        x = x0 + r() * pw;
        var near = Math.exp(-Math.pow((x - cx) / (pw * 0.3), 2));
        g.strokeStyle = r() > 0.45 ? "rgba(20,9,3," + (0.05 + r() * 0.16) + ")" : "rgba(214,160,104," + (0.03 + r() * 0.07) + ")";
        g.lineWidth = 0.6 + r() * 2.2; g.beginPath();
        for (y = 0; y <= h; y += 16) {
          var dx = Math.sin(y / h * Math.PI * 2 + ph) * (6 + near * 16) + Math.sin(y / h * Math.PI * 6 + ph) * 3;
          if (y) g.lineTo(x + dx, y); else g.moveTo(x + dx, y);
        }
        g.stroke();
      }
      g.restore();
      g.fillStyle = "rgba(8,4,2,.6)"; g.fillRect(x0, 0, 2, h);
    }
  }

  P.mount = function (canvas, THREE) {
    var self = this;
    this.THREE = THREE; this.canvas = canvas;
    try { this.renderer = new THREE.WebGLRenderer({ canvas: canvas, antialias: true }); }
    catch (e) { return false; }
    var R = this.renderer;
    R.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    R.shadowMap.enabled = true; R.shadowMap.type = THREE.PCFSoftShadowMap;
    R.toneMapping = THREE.ACESFilmicToneMapping; R.toneMappingExposure = 1.12;
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color("#1d120b");
    this.camera = new THREE.PerspectiveCamera(27, 1, 0.5, 120);
    this.display = getComputedStyle(document.querySelector("h1") || document.body).fontFamily || "sans-serif";

    // light: a window to the upper left, and a small generated room for reflections
    var room = new THREE.Scene(); room.background = new THREE.Color("#6a6259");
    [[-6, 7, 2, 5, 5, "#fff3dc", 9], [7, 5, -4, 3, 5, "#cfe0ee", 3], [0, 9, 0, 8, 2, "#ffffff", 3]].forEach(function (p) {
      var m = new THREE.Mesh(new THREE.PlaneGeometry(p[3], p[4]), new THREE.MeshBasicMaterial({ color: new THREE.Color(p[5]).multiplyScalar(p[6]), side: THREE.DoubleSide }));
      m.position.set(p[0], p[1], p[2]); m.lookAt(0, 0, 0); room.add(m);
    });
    var pm = new THREE.PMREMGenerator(R);
    this.scene.environment = pm.fromScene(room, 0.05).texture; pm.dispose();
    this.scene.environmentIntensity = 0.42;
    var key = new THREE.DirectionalLight("#ffe9c9", 3.1);
    key.position.set(-9, 9.5, 3.5); key.castShadow = true;
    key.shadow.mapSize.set(2048, 2048); key.shadow.radius = 3; key.shadow.bias = -0.0004; key.shadow.normalBias = 0.02;
    var sc = key.shadow.camera; sc.left = -9; sc.right = 9; sc.top = 9; sc.bottom = -9; sc.near = 1; sc.far = 30;
    key.target.position.set(0, 0, -1.4); this.scene.add(key, key.target);

    // the desk runs past every edge of the view
    var wood = this.canvasTexture(1024, 1024, drawWood, true); wood.repeat.set(4, 4);
    var desk = new THREE.Mesh(new THREE.PlaneGeometry(64, 64), new THREE.MeshStandardMaterial({ map: wood, roughness: 0.62 }));
    desk.rotation.x = -Math.PI / 2; desk.position.y = -0.06; desk.receiveShadow = true; this.scene.add(desk);

    // the survey sheet under the model
    this.sheetMat = new THREE.MeshStandardMaterial({ roughness: 0.95 });
    var plain = new THREE.MeshStandardMaterial({ color: "#d9d2bd" });
    var sheet = new THREE.Mesh(new THREE.BoxGeometry(12.6, 0.05, 11.7), [plain, plain, this.sheetMat, plain, plain, plain]);
    sheet.position.set(0, -0.03, -1.35); sheet.receiveShadow = sheet.castShadow = true; this.scene.add(sheet);

    // water that fills the triangle
    var tri = new THREE.Shape();
    tri.moveTo(wx(-0.012), -wz(-0.007)); tri.lineTo(wx(1.012), -wz(-0.007)); tri.lineTo(wx(0.5), -wz(H3 + 0.014)); tri.closePath();
    this.water = new THREE.Mesh(new THREE.ExtrudeGeometry(tri, { depth: 1, bevelEnabled: false }),
      new THREE.MeshPhysicalMaterial({ color: "#4f7f96", roughness: 0.08, transparent: true, opacity: 0.74, clearcoat: 1 }));
    this.water.rotation.x = -Math.PI / 2; this.water.scale.z = 0.001; this.water.visible = false; this.water.renderOrder = 3;
    this.scene.add(this.water);

    // the pin and its flag
    var brass = new THREE.MeshStandardMaterial({ color: "#d3a552", roughness: 0.26, metalness: 1 });
    this.pin = new THREE.Group();
    var shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 1.7, 24), brass); shaft.position.y = 0.95;
    var tip = new THREE.Mesh(new THREE.ConeGeometry(0.035, 0.14, 24), brass); tip.rotation.x = Math.PI; tip.position.y = 0.05;
    var ball = new THREE.Mesh(new THREE.SphereGeometry(0.15, 40, 24), new THREE.MeshPhysicalMaterial({ color: "#c2410c", roughness: 0.22, clearcoat: 1 })); ball.position.y = 1.86;
    [shaft, tip, ball].forEach(function (m) { m.castShadow = true; });
    this.grab = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.42, 2.2, 10), new THREE.MeshBasicMaterial({ visible: false })); this.grab.position.y = 1.1;
    this.flag = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshStandardMaterial({ roughness: 0.9, side: THREE.DoubleSide })); this.flag.castShadow = true;
    this.pin.add(shaft, tip, ball, this.flag, this.grab); this.pin.visible = false; this.scene.add(this.pin);

    // red thread to the nearest border, with a brass tack and a paper tag
    this.thread = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshStandardMaterial({ color: "#b3201c", roughness: 0.8 })); this.thread.castShadow = true;
    this.tack = new THREE.Mesh(new THREE.SphereGeometry(0.09, 24, 16), brass); this.tack.castShadow = true;
    this.tag = new THREE.Sprite(new THREE.SpriteMaterial({ depthTest: false, transparent: true, toneMapped: false })); this.tag.renderOrder = 9;
    this.thread.visible = this.tack.visible = this.tag.visible = false;
    this.scene.add(this.thread, this.tack, this.tag);

    this.ok = true; this.resize();
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(function () {
      if (self.grid) { self.sheetKey = self.flagName = self.tagText = null; self.drawSheet(); self.names(); self.dirty = true; }
    });
    return true;
  };

  /* Text on paper or straight on the board. */
  P.textTexture = function (lines, o) {
    var size = 96, pad = o.pad, font = (o.weight || 700) + " " + size + "px " + this.display;
    var probe = document.createElement("canvas").getContext("2d"); probe.font = font;
    var w = Math.max.apply(null, lines.map(function (l) { return probe.measureText(l).width; })) + size * pad * 2;
    var h = lines.length * size * 1.02 + size * pad * 1.3;
    var t = this.canvasTexture(Math.ceil(w), Math.ceil(h), function (g) {
      if (o.bg) { g.fillStyle = o.bg; g.fillRect(0, 0, w + 1, h + 1); }
      g.font = font; g.textAlign = "center"; g.textBaseline = "middle"; g.fillStyle = o.color;
      lines.forEach(function (l, i) { g.fillText(l, w / 2, h / 2 + (i - (lines.length - 1) / 2) * size * 1.02 + size * 0.04); });
    });
    return { texture: t, ratio: w / h };
  };

  P.drawSheet = function () {
    var axes = this.grid.axisLabels, key = axes.join(), self = this;
    if (this.sheetKey === key) return;
    this.sheetKey = key;
    if (this.sheetMat.map) this.sheetMat.map.dispose();
    var SW = 12.6, SH = 11.7, k = 2048 / SW;
    this.sheetMat.map = this.canvasTexture(2048, Math.round(SH * k), function (g, w, h) {
      function X(x) { return (wx(x) + SW / 2) * k; }
      function Y(y) { return (wz(y) + 1.35 + SH / 2) * k; }
      var r = noise(9), i;
      g.fillStyle = "#e9e4d2"; g.fillRect(0, 0, w, h);
      for (i = 0; i < 5000; i++) { g.fillStyle = r() > 0.5 ? "rgba(120,100,60,.05)" : "rgba(255,255,255,.12)"; g.fillRect(r() * w, r() * h, 1 + r() * 3, 1 + r() * 3); }
      g.strokeStyle = "rgba(40,62,50,.16)"; g.lineWidth = 2;
      for (i = 0; i * 0.5 * k < w; i++) { g.beginPath(); g.moveTo(i * 0.5 * k, 0); g.lineTo(i * 0.5 * k, h); g.moveTo(0, i * 0.5 * k); g.lineTo(w, i * 0.5 * k); g.stroke(); }
      g.strokeStyle = "rgba(24,38,30,.75)"; g.lineWidth = 4; g.strokeRect(26, 26, w - 52, h - 52);
      g.fillStyle = "#18261e"; g.textBaseline = "middle";
      function put(txt, x, y, al) { g.font = "700 88px " + self.display; g.textAlign = al; g.fillText(txt.toUpperCase(), x, y); }
      put(axes[0], X(0) - 60, Y(0) + 105, "left"); put(axes[1], X(1) + 60, Y(0) + 105, "right"); put(axes[2], X(0.5), Y(H3) - 84, "center");
      g.lineWidth = 4; g.strokeStyle = "#18261e"; g.beginPath();
      for (i = 0; i <= 10; i++) { g.moveTo(X(i / 10), Y(0) + 12); g.lineTo(X(i / 10), Y(0) + (i % 5 ? 32 : 46)); }
      g.stroke();
    });
    this.sheetMat.needsUpdate = true;
  };

  P.resize = function () {
    if (!this.ok) return;
    var w = this.canvas.clientWidth || 640, h = this.canvas.clientHeight || 480;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.placeCamera();
  };

  P.placeCamera = function () {
    var phi = this.topDown ? 0.001 : this.orbit.phi, th = this.topDown ? 0 : this.orbit.theta, cam = this.camera;
    var w = this.canvas.clientWidth || 1, h = this.canvas.clientHeight || 1, wide = w > 1000;
    var half = Math.tan(cam.fov * Math.PI / 360);
    var room = wide ? w - 420 : w;                                 // the slip and the card overlap the sheet's empty corners
    var d = Math.max(5.9 * (0.62 + 0.38 * Math.cos(phi)) / half + 1.5, 5.9 / (half * room / h) + (this.topDown ? 0 : 1.6));
    cam.position.set(Math.sin(th) * Math.sin(phi) * d, Math.cos(phi) * d, -1.35 + Math.cos(th) * Math.sin(phi) * d);
    cam.lookAt(0, 0.15, -1.35);
    cam.updateProjectionMatrix();
    if (this.flag) this.flagFace();
    this.dirty = true;
  };
  P.setTopDown = function (on) { this.topDown = !!on; this.placeCamera(); this.draw(); };
  P.orbitBy = function (dx, dy) {
    if (this.topDown) return;
    this.orbit.theta = Math.max(-0.85, Math.min(0.85, this.orbit.theta - dx * 0.005));
    this.orbit.phi = Math.max(0.2, Math.min(1.02, this.orbit.phi - dy * 0.005));
    this.placeCamera();
  };

  /* A model keeps its board colour while it is on the table. */
  P.stock = function (id) {
    if (!(id in this.tint)) {
      var used = {}, self = this, i = 0;
      Object.keys(this.lands).forEach(function (k) { used[self.tint[k]] = 1; });
      while (i < STOCK.length - 1 && used[i]) i++;
      this.tint[id] = i;
    }
    return STOCK[this.tint[id]];
  };

  /* Lead of `id` at a grid point: positive on its own land, negative elsewhere. The engine has
     already named the winner; the unrounded scores only place the edge between two points. They are
     linear across the triangle, so straight interpolation finds the true border. */
  function lead(c, id) {
    if (c.flooded) return -1;
    var own = null, best = -Infinity, low = Infinity;
    c.close.forEach(function (s) { low = Math.min(low, s[1]); if (s[0] === id) own = s[1]; else best = Math.max(best, s[1]); });
    if (own === null) own = low - 1;
    if (best === -Infinity) return LEVELS[LEVELS.length - 1] + 1;
    return c.winnerId === id ? Math.max(own - best, 0.004) : Math.min(own - best, -0.004);
  }

  P.land = function (id, F, tris) {
    var THREE = this.THREE, pos = [], nor = [], col = [], top = 0;
    var tint = new THREE.Color(this.stock(id)), pale = new THREE.Color("#fff6e2"), core = new THREE.Color(CORE);
    function v(x, y, z, nx, ny, nz, c) { pos.push(x, y, z); nor.push(nx, ny, nz); col.push(c.r, c.g, c.b); }
    LEVELS.forEach(function (L, n) {
      var y1 = (n + 1) * STEP, y0 = n * STEP, face = tint.clone().lerp(pale, n * 0.045), edge = core.clone().lerp(tint, 0.38);
      function wall(a, b) {      // the outside is to the right of a -> b
        var ax = wx(a[0]), az = wz(a[1]), bx = wx(b[0]), bz = wz(b[1]), dx = bx - ax, dz = bz - az, l = Math.hypot(dx, dz);
        if (l < 1e-6) return;
        var nx = -dz / l, nz = dx / l;
        v(ax, y0, az, nx, 0, nz, edge); v(bx, y0, bz, nx, 0, nz, edge); v(bx, y1, bz, nx, 0, nz, edge);
        v(ax, y0, az, nx, 0, nz, edge); v(bx, y1, bz, nx, 0, nz, edge); v(ax, y1, az, nx, 0, nz, edge);
      }
      tris.forEach(function (t) {
        var poly = [], i, any = false;
        for (i = 0; i < 3; i++) if (F[t.v[i].n] >= L) any = true;
        if (!any) return;
        top = Math.max(top, n + 1);
        for (i = 0; i < 3; i++) {
          var a = t.v[i], b = t.v[(i + 1) % 3], fa = F[a.n], fb = F[b.n];
          if (fa >= L) poly.push([a.x, a.y, t.rim[i]]);
          if ((fa >= L) !== (fb >= L)) {
            var s = (L - fa) / (fb - fa);
            poly.push([a.x + (b.x - a.x) * s, a.y + (b.y - a.y) * s, fa >= L ? true : t.rim[i]]);   // leaving the region: the next edge is the cut
          }
        }
        for (i = 1; i < poly.length - 1; i++) [poly[0], poly[i], poly[i + 1]].forEach(function (q) { v(wx(q[0]), y1, wz(q[1]), 0, 1, 0, face); });
        for (i = 0; i < poly.length; i++) if (poly[i][2]) wall(poly[i], poly[(i + 1) % poly.length]);
      });
    });
    var g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3));
    g.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
    if (!this.boardMat) this.boardMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.88, side: THREE.DoubleSide });
    var m = new THREE.Mesh(g, this.boardMat); m.castShadow = m.receiveShadow = true;
    var group = new THREE.Group(); group.add(m); group.userData = { id: id, top: top * STEP, F: F };
    return group;
  };

  P.setGrid = function (grid, S, animate) {
    if (this.anim) this.finish();
    var self = this, at = {}, tris = [], old = this.lands, next = {}, moved = [], gone = [];
    this.grid = grid; this.at = at;
    grid.cells.forEach(function (c, n) { c.n = n; at[c.i + "," + c.j] = c; });
    function cell(i, j) { return at[i + "," + j]; }
    function tri(a, b, c) {
      if ((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x) < 0) { var t = b; b = c; c = t; }   // counter-clockwise
      var vs = [a, b, c];
      tris.push({ v: vs, rim: vs.map(function (p, i) { var q = vs[(i + 1) % 3]; return (!p.i && !q.i) || (!p.j && !q.j) || (!p.k && !q.k); }) });
    }
    grid.cells.forEach(function (c) {
      if (c.k > 0) tri(c, cell(c.i + 1, c.j), cell(c.i, c.j + 1));
      if (c.k > 0 && c.j > 0) tri(c, cell(c.i + 1, c.j), cell(c.i + 1, c.j - 1));
    });
    this.lands = {};
    Object.keys(old).forEach(function (id) { if (grid.winners[id]) self.lands[id] = old[id]; else gone.push(old[id]); });
    Object.keys(grid.winners).sort(function (a, b) { return grid.winners[b] - grid.winners[a]; }).forEach(function (id) {
      var F = grid.cells.map(function (c) { return lead(c, id); });
      var sig = F.map(function (f) { return f > 0 ? f.toFixed(1) : ""; }).join();
      if (old[id] && old[id].userData.sig === sig) { next[id] = old[id]; return; }    // this land did not change, so it stays put
      if (old[id]) gone.push(old[id]);
      next[id] = self.lands[id] = self.land(id, F, tris); next[id].userData.sig = sig;
      self.scene.add(next[id]); moved.push(next[id]);
    });
    this.lands = next; this.flooded = grid.cells.every(function (c) { return c.flooded; });
    this.drawSheet(); this.names();
    this.anim = { gone: gone, moved: moved, t0: performance.now(), from: this.water.scale.z };
    if (!animate || this.reduce || !Object.keys(old).length) this.finish(); else this.step(0);
    this.dirty = true;
  };

  P.step = function (t) {
    var a = this.anim, sink = Math.min(1, t / 0.5), rise = Math.max(0, (t - 0.42) / 0.58);
    sink = sink * sink; rise = 1 - Math.pow(1 - rise, 3);
    a.gone.forEach(function (g) { g.position.y = -sink * (g.userData.top + 0.1); });
    a.moved.forEach(function (g) { g.position.y = -(1 - rise) * (g.userData.top + 0.1); });
    this.setWater(this.flooded ? a.from + (0.85 - a.from) * t : Math.max(a.from * (1 - t), a.gone.length ? Math.sin(Math.PI * t) * 0.42 : 0));
  };
  P.setWater = function (h) { this.water.scale.z = Math.max(0.001, h); this.water.visible = h > 0.01; };
  P.finish = function () {
    var a = this.anim, self = this;
    if (!a) return;
    a.gone.forEach(function (g) {
      self.scene.remove(g);
      g.traverse(function (o) { if (o.geometry) o.geometry.dispose(); if (o.userData.own) { o.material.map.dispose(); o.material.dispose(); } });
    });
    a.moved.forEach(function (g) { g.position.y = 0; });
    this.setWater(this.flooded ? 0.85 : 0); this.anim = null; this.dirty = true;
  };

  /* Print each name flat on its own land, as large as fits inside the border. */
  P.names = function () {
    var self = this, THREE = this.THREE, N = this.grid.res, at = this.at, cells = this.grid.cells, label = {};
    this.grid.labels.forEach(function (l) { label[l.id] = l.name; });
    function owner(x, y) {
      var k = y / H3, j = x - k / 2, J = Math.round(j * N), K = Math.round(k * N), c = at[(N - J - K) + "," + J];
      return c ? c.winnerId : null;
    }
    Object.keys(this.lands).forEach(function (id) {
      var land = self.lands[id], F = land.userData.F, name = label[id] || id, w = name.split(" "), best = null, prev = land.userData.name;
      if (prev) { land.remove(prev); prev.material.map.dispose(); prev.material.dispose(); prev.geometry.dispose(); land.userData.name = null; }
      var forms = [[name]];
      for (var i = 1; i < w.length; i++) forms.push([w.slice(0, i).join(" "), w.slice(i).join(" ")]);
      if (w.length > 2) forms.push(w);
      forms.forEach(function (lines) {
        var tw = Math.max.apply(null, lines.map(function (l) { return l.length; })) * 0.5 + 0.5, th = lines.length * 1.02 + 0.3;
        [0.095, 0.08, 0.066, 0.054, 0.044, 0.036].some(function (s) {
          if (best && best.s >= s) return true;
          var hw = tw * s / 2, hh = th * s / 2, pick = null;
          cells.forEach(function (c) {
            if (c.winnerId !== id) return;
            for (var a = -3; a <= 3; a++) for (var b = -1; b <= 1; b++) if (owner(c.x + hw * a / 3, c.y + hh * b) !== id) return;
            if (!pick || F[c.n] > F[pick.n]) pick = c;
          });
          if (pick) best = { s: s, lines: lines, c: pick };
          return !!pick;
        });
      });
      if (!best) return;                       // too thin for a name; the pin's flag still tells you
      var t = self.textTexture(best.lines, { color: "#fffaf0", pad: 0.1 }), h = best.s * W * (best.lines.length * 1.02 + 0.13);
      var m = new THREE.Mesh(new THREE.PlaneGeometry(h * t.ratio, h), new THREE.MeshBasicMaterial({ map: t.texture, transparent: true, depthTest: false, toneMapped: false, opacity: 0.94 }));
      m.rotation.x = -Math.PI / 2; m.position.set(wx(best.c.x), self.heightAt(best.c) + 0.012, wz(best.c.y)); m.renderOrder = 2; m.userData.own = true;
      land.userData.name = m; land.add(m);
    });
  };

  P.heightAt = function (c) {
    if (!c || c.flooded) return 0;
    var n = 0;
    var d = lead(c, c.winnerId);
    while (n < LEVELS.length && d >= LEVELS[n]) n++;
    return Math.max(1, n) * STEP;
  };

  P.setPin = function (bary, S, name) {
    var xy = S.baryToXY(bary), c = S.nearestCell(this.grid, bary);
    this.pin.position.set(wx(xy.x), this.flooded ? 0.1 : this.heightAt(c), wz(xy.y)); this.pin.visible = true;
    if (this.flagName !== name) {
      this.flagName = name;
      var t = this.textTexture([name || "Under water"], { color: "#fff", bg: "#a8380b", pad: 0.3 }), m = this.flag.material;
      if (m.map) m.map.dispose();
      m.map = t.texture; m.needsUpdate = true;
      this.flagW = 0.5 * t.ratio; this.flag.scale.set(this.flagW, 0.5, 1);
    }
    this.flag.renderOrder = 3; this.flag.material.transparent = true;   // the flag flies over printed names
    this.flagFace(); this.dirty = true;
  };
  P.flagFace = function () {
    var d = this.camera.position, p = this.pin.position, w = (this.flagW || 1) / 2 + 0.03;
    var yaw = this.topDown ? 0 : Math.atan2(d.x - p.x, d.z - p.z);
    this.flag.rotation.set(this.topDown ? -Math.PI / 2 : -0.32, yaw, 0, "YXZ");
    this.flag.position.set(Math.cos(yaw) * w, 1.45, -Math.sin(yaw) * w);
  };

  P.setString = function (from, to, S, text) {
    var on = !!to && !this.flooded, THREE = this.THREE;
    this.thread.visible = this.tack.visible = this.tag.visible = on; this.dirty = true;
    if (!on) return;
    var a = S.baryToXY(from), b = S.baryToXY(to);
    var A = new THREE.Vector3(wx(a.x), this.heightAt(S.nearestCell(this.grid, from)) + 0.5, wz(a.y));
    var B = new THREE.Vector3(wx(b.x), this.heightAt(S.nearestCell(this.grid, to)) + 0.05, wz(b.y));
    this.thread.geometry.dispose(); this.thread.geometry = new THREE.TubeGeometry(new THREE.LineCurve3(A, B), 1, 0.022, 8);
    this.tack.position.copy(B);
    if (text && text !== this.tagText) {
      this.tagText = text;
      var t = this.textTexture([text], { color: "#231a10", bg: "#f6efdc", pad: 0.32, weight: 600 }), m = this.tag.material;
      if (m.map) m.map.dispose();
      m.map = t.texture; m.needsUpdate = true; this.tag.scale.set(0.42 * t.ratio, 0.42, 1);
    }
    this.tag.position.copy(B); this.tag.center.set(B.x > A.x ? -0.06 : 1.06, 0.5);
  };
  P.markCross = function () {};

  P.ray = function (ev, objs) {
    var r = this.canvas.getBoundingClientRect(), ray = new this.THREE.Raycaster();
    ray.setFromCamera({ x: (ev.clientX - r.left) / r.width * 2 - 1, y: 1 - (ev.clientY - r.top) / r.height * 2 }, this.camera);
    return ray.intersectObjects(objs, true)[0];
  };
  P.hitPin = function (ev) { return this.ok && !!this.ray(ev, [this.grab]); };
  P.hitBoard = function (ev, S) {
    if (!this.ok) return null;
    var self = this, h = this.ray(ev, Object.keys(this.lands).map(function (k) { return self.lands[k].children[0]; }));
    return h ? S.xyToBary(h.point.x / W + 0.5, H3 / 3 - h.point.z / W) : null;
  };

  P.draw = function () { if (this.ok) { this.renderer.render(this.scene, this.camera); this.dirty = false; } };
  P.start = function () {
    if (!this.ok || this.running) return;
    this.running = true; this.dirty = true;
    var self = this;
    (function loop() {
      if (!self.running) return;
      if (self.anim) {
        var t = Math.max(0, Math.min(1, (performance.now() - self.anim.t0) / 950));
        if (t >= 1) self.finish(); else { self.step(t); self.dirty = true; }
      }
      if (self.dirty) self.draw();
      self.raf = requestAnimationFrame(loop);
    })();
  };
  P.stop = function () { this.running = false; cancelAnimationFrame(this.raf); };

  root.ModelScoutRelief = Relief;
})(this);
