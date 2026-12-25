// Sancho Rossi — écran de chargement : un cerf de face, au repos, s'efface au profit de
// l'aigle du logo, qui prend son envol. Script classique, joué avant les modules.
// Le cerf est dessiné en traits de craie ; l'aigle est le logo posé sur une aile articulée
// (épaule, coude, poignet) qui suit le battement d'un aigle royal au décollage.
// window.srSplash se résout à la fin (ou au toucher) ; main.js attend ce signal.
(function () {
  "use strict";
  var finish;
  window.srSplash = new Promise(function (done) { finish = done; });
  var canvas = document.getElementById("splash-anim");
  var splash = document.getElementById("splash");
  if (!canvas || !canvas.getContext) return finish();
  var ctx = canvas.getContext("2d");
  // L'aigle a sa propre toile (WebGL : une surface souple, sans couture).
  var sky = document.createElement("canvas");
  sky.className = "splash-anim";
  splash.insertBefore(sky, canvas.nextSibling);
  var gl = sky.getContext("webgl", { premultipliedAlpha: true });

  var W = 0, H = 0, unit = 0;
  function resize() {
    var dpr = Math.min(2, window.devicePixelRatio || 1);
    W = canvas.clientWidth || window.innerWidth;
    H = canvas.clientHeight || window.innerHeight;
    canvas.width = sky.width = Math.round(W * dpr);
    canvas.height = sky.height = Math.round(H * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    if (gl) gl.viewport(0, 0, sky.width, sky.height);
    unit = Math.min(W * 0.78, H * 0.55, 380) / 2.6; // pixels par unité du cerf
  }

  // ---------- Hasard reproductible ----------
  var seed = 7;
  function rnd() { seed = (seed * 16807) % 2147483647; return seed / 2147483647; }

  // ---------- Le cerf : des os épais [départ, arrivée, rayon1, rayon2] ----------
  // Repère : x vers sa gauche, y vers le haut, z vers l'avant.
  function skeleton() {
    function p(x, y, z) { return [x, y, z]; }
    var bones = [
      [p(0, 0.02, -0.52), p(0, 0.06, 0.36), 0.25, 0.29],          // tronc
      [p(0, 0.14, 0.36), p(0, 0.6, 0.62), 0.19, 0.11],            // cou
      [p(0, 0.66, 0.62), p(0, 0.47, 0.93), 0.14, 0.055],          // tête
      [p(0, 0.08, -0.55), p(0, 0.2, -0.72), 0.07, 0.03],          // queue
      [p(-0.17, 0.02, 0.34), p(0.17, 0.02, 0.34), 0.2, 0.2],      // poitrail
      [p(-0.1, 0.67, 0.67), p(0.1, 0.67, 0.67), 0.085, 0.085],    // front
      [p(0, 0.62, 0.72), p(0, 0.4, 0.95), 0.09, 0.05]             // chanfrein
    ];
    [-1, 1].forEach(function (s) {
      bones.push(
        [p(s * 0.09, 0.73, 0.6), p(s * 0.27, 0.83, 0.55), 0.045, 0.01],   // oreille
        [p(s * 0.06, 0.77, 0.62), p(s * 0.27, 1.03, 0.55), 0.042, 0.034], // bois
        [p(s * 0.27, 1.03, 0.55), p(s * 0.55, 1.2, 0.46), 0.034, 0.024],
        [p(s * 0.55, 1.2, 0.46), p(s * 0.6, 1.53, 0.42), 0.024, 0.006],
        [p(s * 0.27, 1.03, 0.55), p(s * 0.24, 1.36, 0.66), 0.024, 0.006], // andouillers
        [p(s * 0.45, 1.14, 0.49), p(s * 0.42, 1.45, 0.5), 0.02, 0.006],
        [p(s * 0.55, 1.2, 0.46), p(s * 0.78, 1.36, 0.4), 0.022, 0.006]
      );
    });
    [[-1, 0.3], [1, 0.3], [-1, -0.44], [1, -0.44]].forEach(function (leg) {
      var x = leg[0] * 0.17, z = leg[1];
      var hip = p(x, -0.08, z), knee = p(x, -0.52, z + (z > 0 ? 0.03 : -0.1)), foot = p(x, -1.02, z);
      bones.push([hip, knee, 0.1, 0.048], [knee, foot, 0.046, 0.024]);
    });
    return bones;
  }

  // Chaque trait est fixé une fois sur un os : position le long, autour et dans l'épaisseur.
  var N = 1400, grains = [];
  (function () {
    var bones = skeleton(), weights = bones.map(function (b) {
      var len = Math.hypot(b[1][0] - b[0][0], b[1][1] - b[0][1], b[1][2] - b[0][2]);
      return len * (b[2] + b[3]) + len * 0.035;
    });
    var total = weights.reduce(function (s, w) { return s + w; }, 0), bone = 0, acc = weights[0];
    for (var i = 0; i < N; i++) {
      while ((i + 0.5) / N * total > acc && bone < bones.length - 1) acc += weights[++bone];
      grains.push({ bone: bone, t: rnd(), a: rnd() * 6.283, r: Math.sqrt(rnd()), j: rnd(), delay: rnd() });
    }
  })();

  function clamp(v) { return v < 0 ? 0 : v > 1 ? 1 : v; }
  function smooth(v) { v = clamp(v); return v * v * v * (v * (v * 6 - 15) + 10); }
  function span(t, from, to) { return smooth((t - from) / (to - from)); }

  function project(x, y, z) {
    var k = 6 / (6 - z);
    return [W / 2 + x * unit * k, H * 0.45 - (y - 0.2) * unit * k];
  }

  var bones = skeleton();
  var shape = grains.map(function (g) {
    var b = bones[g.bone], p = b[0], q = b[1];
    var ux = q[0] - p[0], uy = q[1] - p[1], uz = q[2] - p[2], len = Math.hypot(ux, uy, uz) || 1;
    ux /= len; uy /= len; uz /= len;
    var vx = uz, vz = -ux, vl = Math.hypot(vx, vz);
    if (vl < 1e-3) { vx = 1; vz = 0; vl = 1; }
    vx /= vl; vz /= vl;
    var wx = uy * vz, wy = uz * vx - ux * vz, wz = -uy * vx;
    var rad = (b[2] + (b[3] - b[2]) * g.t) * g.r, ca = Math.cos(g.a) * rad, sa = Math.sin(g.a) * rad;
    var at = [p[0] + ux * len * g.t + vx * ca + wx * sa, p[1] + uy * len * g.t + wy * sa,
      p[2] + uz * len * g.t + vz * ca + wz * sa];
    return { at: at, to: [at[0] + ux * 0.09, at[1] + uy * 0.09, at[2] + uz * 0.09], j: g.j };
  });

  function deer(alpha, rise) {
    if (alpha <= 0) return;
    ctx.strokeStyle = "#fff";
    ctx.lineCap = "round";
    var width = Math.max(1, unit * 0.014);
    [0, 1, 2].forEach(function (tone) {
      ctx.globalAlpha = alpha * [0.45, 0.7, 0.95][tone];
      ctx.lineWidth = width * [1.7, 1.25, 0.85][tone];
      ctx.beginPath();
      for (var i = tone; i < N; i += 3) {
        var s = shape[i], a = project(s.at[0], s.at[1], s.at[2]), b = project(s.to[0], s.to[1], s.to[2]);
        var sx = b[0] - a[0], sy = b[1] - a[1];
        // Vu dans l'axe, un os n'a plus de longueur : le poil retombe.
        if (Math.hypot(sx, sy) < unit * 0.045) { sx = (s.j - 0.5) * unit * 0.03; sy = unit * 0.065; }
        ctx.moveTo(a[0] - sx / 2, a[1] - sy / 2 - rise);
        ctx.lineTo(a[0] + sx / 2, a[1] + sy / 2 - rise);
      }
      ctx.stroke();
    });
    ctx.globalAlpha = 1;
  }

  // ---------- L'aigle : le logo tendu sur une grille articulée ----------
  // Repère du dessin : largeur = 1, x depuis l'axe du corps, y depuis le haut.
  var COLS = 72, ROWS = 64, rest = [], ratio = 1, prog = null, buffer = null, place = null;
  var SHOULDER = [0.03, 0.55], ELBOW = [0.15, 0.41], WRIST = [0.25, 0.28];
  var BODY = 0.575; // au-dessous : serres et queue, qui ne battent pas

  function turn(x, y, pivot, angle) {
    var c = Math.cos(angle), s = Math.sin(angle), dx = x - pivot[0], dy = y - pivot[1];
    return [pivot[0] + dx * c - dy * s, pivot[1] + dx * s + dy * c];
  }

  // Un battement d'aigle : la descente, ailes tendues et pointes relevées par l'air, dure
  // plus que la remontée, où le poignet se plie et la pointe traîne.
  function wing(p) {
    p = p - Math.floor(p);
    var s = p < 0.57 ? Math.PI * p / 0.57 : Math.PI + Math.PI * (p - 0.57) / 0.43;
    function sq(v) { return v > 0 ? v * v : 0; }
    return {
      shoulder: 1.18 * (1 - Math.cos(s)) / 2,
      elbow: 0.45 * sq(-Math.sin(s - 0.35)) - 0.08 * sq(Math.sin(s - 0.35)),
      wrist: 0.8 * sq(-Math.sin(s - 0.7)) - 0.3 * sq(Math.sin(s - 0.6)),
      lift: -Math.cos(s - 0.5) // le corps monte à la descente des ailes
    };
  }

  // Les angles : positifs vers le bas. `amount` fond le repos (le logo exact) et le battement.
  function pose(x, y, w, amount) {
    var side = x < 0 ? -1 : 1, ax = Math.abs(x);
    var k = smooth((BODY - y) / 0.06 + 0.5);
    if (k <= 0 || !amount) return [x, y];
    var q = turn(ax, y, WRIST, w.wrist * amount * smooth((ax - 0.19) / 0.12));
    q = turn(q[0], q[1], ELBOW, w.elbow * amount * smooth((ax - 0.09) / 0.12));
    q = turn(q[0], q[1], SHOULDER, w.shoulder * amount * smooth(ax / 0.1));
    return [side * (ax + (q[0] - ax) * k), y + (q[1] - y) * k];
  }

  function setup(img) {
    ratio = img.height / img.width;
    for (var j = 0; j <= ROWS; j++)
      for (var i = 0; i <= COLS; i++) rest.push([i / COLS - 0.5, j / ROWS * ratio]);
    if (!gl) return;
    function shader(type, src) {
      var s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      return s;
    }
    prog = gl.createProgram();
    gl.attachShader(prog, shader(gl.VERTEX_SHADER,
      "attribute vec2 p; attribute vec2 uv; varying vec2 v; void main(){ v = uv; gl_Position = vec4(p, 0.0, 1.0); }"));
    gl.attachShader(prog, shader(gl.FRAGMENT_SHADER,
      "precision mediump float; uniform sampler2D logo; uniform float alpha; varying vec2 v;" +
      "void main(){ float a = texture2D(logo, v).a * alpha; gl_FragColor = vec4(a); }"));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) { gl = null; return; }
    gl.useProgram(prog);

    var uv = new Float32Array(rest.length * 2), index = [];
    rest.forEach(function (r, n) { uv[n * 2] = r[0] + 0.5; uv[n * 2 + 1] = r[1] / ratio; });
    for (var y = 0; y < ROWS; y++)
      for (var x = 0; x < COLS; x++) {
        var n = y * (COLS + 1) + x;
        index.push(n, n + 1, n + COLS + 1, n + 1, n + COLS + 2, n + COLS + 1);
      }
    var uvBuffer = gl.createBuffer(), uvLoc = gl.getAttribLocation(prog, "uv");
    gl.bindBuffer(gl.ARRAY_BUFFER, uvBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, uv, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(uvLoc);
    gl.vertexAttribPointer(uvLoc, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(index), gl.STATIC_DRAW);
    buffer = gl.createBuffer();
    place = gl.getAttribLocation(prog, "p");
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  }

  // (cx, cy) : centre du dessin ; w : sa largeur à l'écran.
  function eagle(cx, cy, w, beat, amount, alpha) {
    if (!gl || !prog) return;
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (alpha <= 0) return;
    var now = wing(beat), pos = new Float32Array(rest.length * 2), top = cy - w * ratio / 2;
    rest.forEach(function (r, n) {
      var q = pose(r[0], r[1], now, amount);
      pos[n * 2] = (cx + q[0] * w) / W * 2 - 1;
      pos[n * 2 + 1] = 1 - (top + q[1] * w) / H * 2;
    });
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, pos, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(place);
    gl.vertexAttribPointer(place, 2, gl.FLOAT, false, 0, 0);
    gl.uniform1f(gl.getUniformLocation(prog, "alpha"), alpha);
    gl.drawElements(gl.TRIANGLES, COLS * ROWS * 6, gl.UNSIGNED_SHORT, 0);
  }

  function logoWidth() { return Math.min(W * 0.66, H * 0.42, 300); }

  var TAKEOFF = 1.5, END = 3, HZ = 1.9; // un aigle royal décolle à environ 2 battements/s

  function frame(t) {
    ctx.clearRect(0, 0, W, H);
    var out = span(t, 0.9, 1.35);
    deer(span(t, 0, 0.35) * (1 - out), out * unit * 0.1);

    var go = clamp((t - TAKEOFF) / (END - TAKEOFF));
    var amount = span(t, TAKEOFF - 0.1, TAKEOFF + 0.15);
    var beat = Math.max(0, t - TAKEOFF) * HZ, w = logoWidth() * (1 + 0.15 * go);
    // Une brève flexion avant de s'arracher, puis une montée qui s'accélère, portée par
    // chaque descente des ailes.
    var crouch = Math.sin(Math.PI * clamp((t - 1.3) / 0.3)) * w * 0.035;
    var cy = H * 0.43 + crouch - Math.pow(go, 1.9) * H * 0.78 - wing(beat).lift * w * 0.04 * amount;
    eagle(W / 2, cy, w, beat, amount, span(t, 1.0, 1.45) * (1 - span(go, 0.85, 1)));
  }

  var over = false, start = null;
  function end() {
    if (over) return;
    over = true;
    finish();
  }

  var img = new Image();
  resize();
  window.addEventListener("resize", function () { if (!over) resize(); });
  // Essais : ?splash=1.8 fige l'animation à cet instant.
  var still = /[?&]splash=([\d.]+)/.exec(location.search);
  var calm = window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches;
  var seen = false;
  try { seen = sessionStorage.getItem("sr-splash") === "1"; sessionStorage.setItem("sr-splash", "1"); } catch (e) { /* stockage fermé */ }

  // Une seule fois par ouverture : un rafraîchissement, ou le réglage « moins d'animations »,
  // montre le logo sans attendre.
  var quiet = !still && (calm || seen);
  img.onload = function () {
    setup(img);
    if (still) frame(Number(still[1]));
    else if (quiet) eagle(W / 2, H * 0.43, logoWidth(), 0, 0, 1);
  };
  img.src = "assets/logo-t.png";
  if (still) return;
  if (quiet) return end();

  splash.addEventListener("click", end);
  setTimeout(end, 4000); // onglet en arrière-plan : requestAnimationFrame ne tourne pas
  requestAnimationFrame(function step(now) {
    if (start === null) start = now;
    var t = (now - start) / 1000;
    if (!canvas.isConnected) return;
    frame(Math.min(t, END));
    // Le fondu vers la carte (0,45 s) commence pendant la fin de la montée.
    if (t >= END - 0.45) end();
    if (t < END) requestAnimationFrame(step);
  });
})();
