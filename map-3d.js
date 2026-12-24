/* Relief table: stacked board, water plane, survey pin. Uses vendored three.js r170. */
(function (root) {
  "use strict";

  var TINTS = [0x4f8a64, 0xd4893f, 0x4d7eae, 0xb85d78, 0x7a9a45, 0xc46d42, 0x3f8f94, 0x7468a8];

  function Relief(opts) {
    this.opts = opts || {};
    this.ok = false;
    this.THREE = null;
    this.renderer = null;
    this.scene = null;
    this.camera = null;
    this.board = null;
    this.water = null;
    this.pin = null;
    this.flag = null;
    this.string = null;
    this.cross = null;
    this.table = null;
    this.grid = null;
    this.heights = null;
    this.targetHeights = null;
    this.animating = false;
    this.animStart = 0;
    this.orbit = { theta: 0.28, phi: 0.7, dist: 2.2 };
    this.topDown = false;
    this.running = false;
    this.raf = 0;
    this.reduce = !!opts.reduceMotion;
  }

  Relief.prototype.mount = function (canvas, THREE) {
    this.THREE = THREE;
    this.canvas = canvas;
    try {
      this.renderer = new THREE.WebGLRenderer({ canvas: canvas, antialias: true, alpha: false });
    } catch (e) {
      this.ok = false;
      return false;
    }
    if (!this.renderer.getContext()) { this.ok = false; return false; }
    this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0xd8c4a4);
    this.camera = new THREE.PerspectiveCamera(38, 1, 0.05, 20);
    var amb = new THREE.AmbientLight(0xfff1dc, 0.7);
    this.scene.add(amb);
    var key = new THREE.DirectionalLight(0xffe2b8, 1.35);
    key.position.set(-1.4, 2.4, 1.1);
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    key.shadow.camera.near = 0.2;
    key.shadow.camera.far = 8;
    key.shadow.camera.left = -2;
    key.shadow.camera.right = 2;
    key.shadow.camera.top = 2;
    key.shadow.camera.bottom = -2;
    this.scene.add(key);
    var fill = new THREE.DirectionalLight(0xd8e0d4, 0.28);
    fill.position.set(1.6, 0.8, -1.2);
    this.scene.add(fill);

    var wood = new THREE.MeshStandardMaterial({ color: 0x6b4a2e, roughness: 0.82, metalness: 0.04 });
    this.table = new THREE.Mesh(new THREE.BoxGeometry(2.5, 0.08, 2.3), wood);
    this.table.position.y = -0.06;
    this.table.receiveShadow = true;
    this.scene.add(this.table);

    var waterMat = new THREE.MeshStandardMaterial({
      color: 0x6d8ea3, roughness: 0.18, metalness: 0.08, transparent: true, opacity: 0.72
    });
    this.water = new THREE.Mesh(new THREE.PlaneGeometry(1.7, 1.55), waterMat);
    this.water.rotation.x = -Math.PI / 2;
    this.water.position.set(0.5, -0.02, -0.29);
    this.water.receiveShadow = true;
    this.water.visible = false;
    this.scene.add(this.water);
    this.waterY = -0.02;
    this.waterTarget = -0.02;

    this.pin = new THREE.Group();
    var shaft = new THREE.Mesh(
      new THREE.CylinderGeometry(0.018, 0.024, 0.32, 10),
      new THREE.MeshStandardMaterial({ color: 0xb08a3e, roughness: 0.35, metalness: 0.45 })
    );
    shaft.position.y = 0.16;
    shaft.castShadow = true;
    this.pin.add(shaft);
    this.flag = new THREE.Mesh(
      new THREE.PlaneGeometry(0.22, 0.1),
      new THREE.MeshStandardMaterial({ color: 0xc2410c, roughness: 0.7, side: THREE.DoubleSide })
    );
    this.flag.position.set(0.12, 0.28, 0);
    this.pin.add(this.flag);
    this.scene.add(this.pin);

    this.string = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]),
      new THREE.LineBasicMaterial({ color: 0x2a2118 })
    );
    this.scene.add(this.string);

    this.cross = new THREE.Mesh(
      new THREE.PlaneGeometry(0.18, 0.012),
      new THREE.MeshStandardMaterial({ color: 0x1a1612, roughness: 0.9 })
    );
    this.cross.rotation.x = -Math.PI / 2;
    this.cross.visible = false;
    this.scene.add(this.cross);

    this.ok = true;
    this.resize();
    this.placeCamera();
    return true;
  };

  Relief.prototype.resize = function () {
    if (!this.ok) return;
    var w = this.canvas.clientWidth || 640;
    var h = this.canvas.clientHeight || 480;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / Math.max(1, h);
    this.camera.updateProjectionMatrix();
    this.orbit.dist = w < 520 ? 2.9 : 2.2;
    this.placeCamera();
  };

  Relief.prototype.placeCamera = function () {
    var t = this.topDown ? 0.08 : this.orbit.phi;
    var th = this.orbit.theta;
    var d = this.topDown ? 2.55 : this.orbit.dist;
    this.camera.position.set(Math.sin(th) * Math.sin(t) * d + 0.5, Math.cos(t) * d + 0.15, Math.cos(th) * Math.sin(t) * d - 0.28);
    this.camera.lookAt(0.5, 0.08, -0.28);
  };

  Relief.prototype.setTopDown = function (on) {
    this.topDown = !!on;
    this.placeCamera();
    this.draw();
  };

  Relief.prototype.orbitBy = function (dx, dy) {
    if (this.topDown) return;
    this.orbit.theta += dx * 0.005;
    this.orbit.phi = Math.max(0.35, Math.min(1.25, this.orbit.phi + dy * 0.005));
    this.placeCamera();
  };

  function xyToWorld(x, y) {
    return { x: (x - 0.5) * 1.55 + 0.5, z: (-y + 0.29) * 1.55 - 0.29 };
  }

  Relief.prototype.buildBoard = function (grid, S) {
    var THREE = this.THREE;
    if (this.board) {
      this.scene.remove(this.board);
      this.board.traverse(function (o) {
        if (o.geometry) o.geometry.dispose();
      });
    }
    this.board = new THREE.Group();
    var ids = Object.keys(grid.winners).sort(function (a, b) { return grid.winners[b] - grid.winners[a]; });
    var tris = S.meshTriangles(grid);
    var positions = [];
    var colors = [];
    var self = this;
    function pushTri(a, b, c, y, hex) {
      var A = xyToWorld(a.x, a.y), B = xyToWorld(b.x, b.y), C = xyToWorld(c.x, c.y);
      positions.push(A.x, y, A.z, B.x, y, B.z, C.x, y, C.z);
      var col = new THREE.Color(hex);
      for (var i = 0; i < 3; i++) colors.push(col.r, col.g, col.b);
    }
    function wall(p, q, y0, y1, hex) {
      var P = xyToWorld(p.x, p.y), Q = xyToWorld(q.x, q.y);
      positions.push(P.x, y0, P.z, Q.x, y0, Q.z, Q.x, y1, Q.z);
      positions.push(P.x, y0, P.z, Q.x, y1, Q.z, P.x, y1, P.z);
      var col = new THREE.Color(hex).multiplyScalar(0.72);
      for (var i = 0; i < 6; i++) colors.push(col.r, col.g, col.b);
    }
    tris.forEach(function (tri) {
      var win = S.majorityWinner(tri);
      var hex = win.flooded ? 0x6d8ea3 : TINTS[Math.max(0, ids.indexOf(win.winnerId)) % TINTS.length];
      var h = (S.terraceHeight(tri[0]) + S.terraceHeight(tri[1]) + S.terraceHeight(tri[2])) / 3;
      if (self.heights && self.animating) {
        h = h; // target applied later
      }
      pushTri(tri[0], tri[1], tri[2], 0.06 + h, hex);
    });
    // outer skirt of the carved triangle
    var rim = [];
    grid.cells.forEach(function (c) {
      if (c.i === 0 || c.j === 0 || c.k === 0) rim.push(c);
    });
    // crisp terrace walls between neighbouring cells of different height
    var by = {};
    grid.cells.forEach(function (c) { by[c.i + "," + c.j + "," + c.k] = c; });
    grid.cells.forEach(function (c) {
      var nbs = [
        by[(c.i + 1) + "," + c.j + "," + (c.k - 1)],
        by[c.i + "," + (c.j + 1) + "," + (c.k - 1)]
      ];
      nbs.forEach(function (n) {
        if (!n) return;
        var h0 = S.terraceHeight(c), h1 = S.terraceHeight(n);
        if (Math.abs(h0 - h1) < 0.001 && c.winnerId === n.winnerId) return;
        var hex = c.flooded ? 0x6d8ea3 : TINTS[Math.max(0, ids.indexOf(c.winnerId)) % TINTS.length];
        wall(c, n, 0.06 + Math.min(h0, h1), 0.06 + Math.max(h0, h1), hex);
      });
    });
    var geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute("color", new THREE.Float32BufferAttribute(colors, 3));
    geo.computeVertexNormals();
    var mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.78, metalness: 0.02, flatShading: true, side: THREE.DoubleSide });
    var mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    this.board.add(mesh);
    this.scene.add(this.board);
    this.grid = grid;
    this.engine = S;
  };

  Relief.prototype.setGrid = function (grid, S, animate) {
    var prev = this.grid;
    this.buildBoard(grid, S);
    var flooded = grid.cells.some(function (c) { return c.flooded; });
    this.waterTarget = flooded ? 0.11 : -0.04;
    if (!animate || this.reduce) {
      this.water.position.y = this.waterTarget;
      this.waterY = this.waterTarget;
      this.water.visible = flooded;
      this.animating = false;
    } else {
      this.animating = true;
      this.animStart = performance.now();
      this.fromWater = this.waterY;
      this.water.visible = flooded || this.waterY > 0;
    }
    this.draw();
  };

  Relief.prototype.setPin = function (bary, S, name) {
    var xy = S.baryToXY(bary);
    var w = xyToWorld(xy.x, xy.y);
    var cell = S.nearestCell(this.grid, bary);
    var h = 0.06 + S.terraceHeight(cell);
    this.pin.position.set(w.x, h, w.z);
    this.flag.material.color.set(0xc2410c);
    this.pin.userData.name = name || "";
  };

  Relief.prototype.setString = function (fromBary, toBary, S) {
    if (!toBary) { this.string.visible = false; return; }
    var a = S.baryToXY(fromBary), b = S.baryToXY(toBary);
    var A = xyToWorld(a.x, a.y), B = xyToWorld(b.x, b.y);
    var ha = 0.04 + S.terraceHeight(S.nearestCell(this.grid, fromBary));
    var hb = 0.03;
    this.string.geometry.setFromPoints([
      new this.THREE.Vector3(A.x, ha, A.z),
      new this.THREE.Vector3(B.x, hb, B.z)
    ]);
    this.string.visible = true;
  };

  Relief.prototype.markCross = function (bary, S) {
    if (!bary) { this.cross.visible = false; return; }
    var xy = S.baryToXY(bary);
    var w = xyToWorld(xy.x, xy.y);
    this.cross.position.set(w.x, 0.05, w.z);
    this.cross.visible = true;
  };

  Relief.prototype.hitPin = function (ev) {
    if (!this.ok) return false;
    var rect = this.canvas.getBoundingClientRect();
    var x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
    var y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
    var ray = new this.THREE.Raycaster();
    ray.setFromCamera({ x: x, y: y }, this.camera);
    var hits = ray.intersectObject(this.pin, true);
    return hits.length > 0;
  };

  Relief.prototype.hitBoard = function (ev, S) {
    if (!this.ok || !this.board) return null;
    var rect = this.canvas.getBoundingClientRect();
    var x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
    var y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
    var ray = new this.THREE.Raycaster();
    ray.setFromCamera({ x: x, y: y }, this.camera);
    var hits = ray.intersectObject(this.board, true);
    if (!hits.length) return null;
    var p = hits[0].point;
    return S.xyToBary(p.x, -p.z);
  };

  Relief.prototype.tick = function (now) {
    if (!this.ok) return;
    if (this.animating) {
      var t = Math.min(1, (now - this.animStart) / 700);
      var e = 1 - Math.pow(1 - t, 3);
      this.waterY = this.fromWater + (this.waterTarget - this.fromWater) * e;
      this.water.position.y = this.waterY;
      if (t >= 1) {
        this.animating = false;
        this.water.visible = this.waterTarget > 0;
      }
    }
    this.renderer.render(this.scene, this.camera);
  };

  Relief.prototype.draw = function () {
    if (this.ok) this.renderer.render(this.scene, this.camera);
  };

  Relief.prototype.start = function () {
    if (!this.ok || this.running) return;
    this.running = true;
    var self = this;
    function loop(now) {
      if (!self.running) return;
      self.tick(now);
      self.raf = requestAnimationFrame(loop);
    }
    this.raf = requestAnimationFrame(loop);
  };

  Relief.prototype.stop = function () {
    this.running = false;
    if (this.raf) cancelAnimationFrame(this.raf);
  };

  root.ModelScoutRelief = Relief;
})(this);
