// Sancho Rossi — animation de l'écran de chargement : un cerf de face se retourne en
// courant, devient l'aigle du logo et s'envole. Script classique, joué avant les modules.
// Tout est fait de traits de craie : le même trait dessine le cerf puis le logo.
// window.srSplash se résout à la fin (ou au toucher) ; main.js attend ce signal.
(function () {
  "use strict";
  var finish;
  window.srSplash = new Promise(function (done) { finish = done; });
  var canvas = document.getElementById("splash-anim");
  var splash = document.getElementById("splash");
  if (!canvas || !canvas.getContext) return finish();
  var ctx = canvas.getContext("2d");

  var W = 0, H = 0, unit = 0;
  function resize() {
    var dpr = Math.min(2, window.devicePixelRatio || 1);
    W = canvas.clientWidth || window.innerWidth;
    H = canvas.clientHeight || window.innerHeight;
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    unit = Math.min(W * 0.78, H * 0.55, 380) / 2.6; // pixels par unité du cerf
  }

  // ---------- Hasard reproductible ----------
  var seed = 7;
  function rnd() { seed = (seed * 16807) % 2147483647; return seed / 2147483647; }

  // ---------- Le cerf : des os épais [départ, arrivée, rayon1, rayon2] ----------
  // Repère : x vers sa gauche, y vers le haut, z vers l'avant. Trois poses — debout, appui,
  // bond — et l'on glisse de l'une à l'autre : aucune boucle, un seul élan.
  // Pattes en [y, z] : attache, genou, jarret, sabot.
  var FRONT = [
    [[-0.05, 0.34], [-0.47, 0.37], [-0.76, 0.36], [-1.04, 0.38]],   // debout
    [[-0.19, 0.36], [-0.52, 0.55], [-0.79, 0.40], [-1.04, 0.46]],   // appui
    [[0.0, 0.36], [-0.22, 0.74], [-0.50, 0.62], [-0.64, 0.42]]      // bond : replié
  ];
  var HIND = [
    [[-0.02, -0.46], [-0.38, -0.30], [-0.66, -0.62], [-1.04, -0.50]],
    [[-0.20, -0.46], [-0.50, -0.18], [-0.80, -0.62], [-1.04, -0.40]],
    [[-0.02, -0.48], [-0.34, -0.72], [-0.55, -1.04], [-0.82, -1.28]]  // bond : détendu
  ];

  function skeleton(crouch, leap, lead) {
    var pitch = 0.42 * leap, cp = Math.cos(pitch), sp = Math.sin(pitch);
    // Le corps entier se cabre autour de la hanche, puis quitte le sol.
    function place(x, y, z) {
      var dz = z + 0.45;
      return [x, y * cp + dz * sp + 0.5 * leap, -y * sp + dz * cp - 0.45];
    }
    function body(x, y, z) { return place(x, y - 0.15 * crouch, z); }
    var bones = [
      [body(0, 0.02, -0.5), body(0, 0.07, 0.34), 0.24, 0.29],            // tronc
      [body(-0.14, 0.01, 0.3), body(0.14, 0.01, 0.3), 0.2, 0.2],         // poitrail
      [body(0, 0.14, 0.34), body(0, 0.6, 0.62), 0.2, 0.11],              // cou
      [body(-0.1, 0.68, 0.66), body(0.1, 0.68, 0.66), 0.085, 0.085],     // front
      [body(0, 0.64, 0.68), body(0, 0.42, 0.96), 0.11, 0.045],           // chanfrein
      [body(0, 0.08, -0.53), body(0, 0.2, -0.7), 0.07, 0.03]             // queue
    ];
    [-1, 1].forEach(function (k) {
      bones.push(
        [body(k * 0.09, 0.73, 0.62), body(k * 0.29, 0.82, 0.55), 0.045, 0.01],   // oreille
        [body(k * 0.06, 0.77, 0.63), body(k * 0.28, 1.02, 0.55), 0.042, 0.034],  // bois
        [body(k * 0.28, 1.02, 0.55), body(k * 0.54, 1.22, 0.45), 0.034, 0.024],
        [body(k * 0.54, 1.22, 0.45), body(k * 0.6, 1.55, 0.4), 0.024, 0.005],
        [body(k * 0.28, 1.02, 0.55), body(k * 0.23, 1.37, 0.66), 0.024, 0.005],  // andouillers
        [body(k * 0.45, 1.15, 0.49), body(k * 0.42, 1.47, 0.49), 0.02, 0.005],
        [body(k * 0.54, 1.22, 0.45), body(k * 0.8, 1.37, 0.38), 0.022, 0.005]
      );
    });
    var radius = { front: [0.11, 0.055, 0.034, 0.026], hind: [0.15, 0.065, 0.034, 0.026] };
    [["front", -1], ["front", 1], ["hind", -1], ["hind", 1]].forEach(function (leg) {
      var set = leg[0] === "front" ? FRONT : HIND, r = radius[leg[0]];
      var x = leg[1] * (leg[0] === "front" ? 0.17 : 0.18);
      // Une patte de chaque paire devance l'autre : le bond n'est pas symétrique.
      var ahead = leg[1] < 0 ? lead : 0;
      var joints = set[0].map(function (from, i) {
        var y = from[0] + (set[1][i][0] - from[0]) * crouch;
        var z = from[1] + (set[1][i][1] - from[1]) * crouch;
        y += (set[2][i][0] - y) * leap + ahead * i * 0.035;
        z += (set[2][i][1] - z) * leap + ahead * i * 0.05;
        // Au sol, les sabots restent posés ; en l'air, tout suit le corps.
        return place(x, y - (i === 0 ? 0.02 * crouch : 0), z);
      });
      for (var i = 0; i < 3; i++) bones.push([joints[i], joints[i + 1], r[i], r[i + 1]]);
    });
    return bones;
  }

  // Chaque trait est fixé une fois sur un os : position le long, autour et dans l'épaisseur.
  var N = 1600, grains = [];
  (function () {
    var bones = skeleton(0, 0, 0), weights = bones.map(function (b) {
      var len = Math.hypot(b[1][0] - b[0][0], b[1][1] - b[0][1], b[1][2] - b[0][2]);
      return len * (b[2] + b[3]) + len * 0.04;
    });
    var total = weights.reduce(function (s, w) { return s + w; }, 0), bone = 0, acc = weights[0];
    for (var i = 0; i < N; i++) {
      while ((i + 0.5) / N * total > acc && bone < bones.length - 1) acc += weights[++bone];
      grains.push({ bone: bone, t: rnd(), a: rnd() * 6.283, r: Math.sqrt(rnd()), j: rnd() });
    }
  })();

  function clamp(v) { return v < 0 ? 0 : v > 1 ? 1 : v; }
  // Départ et arrivée sans à-coup (vitesse et accélération nulles aux deux bouts).
  function smooth(v) { v = clamp(v); return v * v * v * (v * (v * 6 - 15) + 10); }
  function span(t, from, to) { return smooth((t - from) / (to - from)); }

  // Point 3D → écran, après rotation du cerf sur lui-même.
  function project(p, yaw) {
    var c = Math.cos(yaw), s = Math.sin(yaw);
    var rx = p[0] * c + p[2] * s, rz = -p[0] * s + p[2] * c, k = 7 / (7 - rz);
    return [W / 2 + rx * unit * k, H * 0.47 - (p[1] - 0.2) * unit * k];
  }

  // Position et direction de chaque trait sur le cerf, à l'instant t.
  function deer(t) {
    var yaw = span(t, 0.2, 1.15) * 1.22;
    var crouch = span(t, 0.55, 1.0) * (1 - span(t, 1.0, 1.3));
    var leap = span(t, 1.0, 1.65);
    var bones = skeleton(crouch, leap, span(t, 0.9, 1.4));
    var rise = span(t, 1.0, 1.9) * unit * 0.3;
    return grains.map(function (g) {
      var b = bones[g.bone], p = b[0], q = b[1];
      var ux = q[0] - p[0], uy = q[1] - p[1], uz = q[2] - p[2], len = Math.hypot(ux, uy, uz) || 1;
      ux /= len; uy /= len; uz /= len;
      // Deux perpendiculaires à l'os.
      var vx = uz, vz = -ux, vl = Math.hypot(vx, vz);
      if (vl < 1e-3) { vx = 1; vz = 0; vl = 1; }
      vx /= vl; vz /= vl;
      var wx = uy * vz, wy = uz * vx - ux * vz, wz = -uy * vx;
      var rad = (b[2] + (b[3] - b[2]) * g.t) * g.r, ca = Math.cos(g.a) * rad, sa = Math.sin(g.a) * rad;
      var at3 = [p[0] + ux * len * g.t + vx * ca + wx * sa, p[1] + uy * len * g.t + wy * sa,
        p[2] + uz * len * g.t + vz * ca + wz * sa];
      var at = project(at3, yaw), to = project([at3[0] + ux * 0.085, at3[1] + uy * 0.085, at3[2] + uz * 0.085], yaw);
      var sx = to[0] - at[0], sy = to[1] - at[1];
      // Vu dans l'axe, un os n'a presque plus de longueur : le poil retombe, sans bascule.
      var short = clamp(1 - Math.hypot(sx, sy) / (unit * 0.07));
      sx += (g.j - 0.5) * unit * 0.025 * short;
      sy += unit * 0.055 * short;
      return [at[0], at[1] - rise, sx, sy];
    });
  }

  // ---------- Le logo : image blanche + traits répartis sur ses pixels ----------
  var logo = null, targets = null;
  var img = new Image();
  img.onload = function () {
    var c = document.createElement("canvas");
    c.width = img.width; c.height = img.height;
    var g = c.getContext("2d");
    g.drawImage(img, 0, 0);
    var data = g.getImageData(0, 0, c.width, c.height).data, ink = [];
    for (var y = 0; y < c.height; y += 2)
      for (var x = 0; x < c.width; x += 2)
        if (data[(y * c.width + x) * 4 + 3] > 110) ink.push([x / c.width - 0.5, y / c.width - img.height / img.width / 2]);
    g.globalCompositeOperation = "source-in";
    g.fillStyle = "#fff";
    g.fillRect(0, 0, c.width, c.height);
    logo = c;
    if (!ink.length) return;
    targets = pair(ink);
  };

  // Chaque trait du cerf rejoint le point du logo placé comme lui : de gauche à droite puis
  // de haut en bas. Les chemins ne se croisent pas, le dessin coule au lieu d'éclater.
  function pair(ink) {
    var from = deer(MORPH), goals = [], out = new Array(N), COLS = 40;
    for (var i = 0; i < N; i++) goals.push(ink[Math.floor((i + 0.5) / N * ink.length)]);
    var order = from.map(function (s, i) { return i; }).sort(function (a, b) { return from[a][0] - from[b][0]; });
    goals.sort(function (a, b) { return a[0] - b[0]; });
    for (var c = 0; c < COLS; c++) {
      var lo = Math.floor(c * N / COLS), hi = Math.floor((c + 1) * N / COLS);
      var mine = order.slice(lo, hi).sort(function (a, b) { return from[a][1] - from[b][1]; });
      var theirs = goals.slice(lo, hi).sort(function (a, b) { return a[1] - b[1]; });
      for (var k = 0; k < mine.length; k++) out[mine[k]] = theirs[k];
    }
    return out;
  }
  img.src = "assets/logo-t.png";

  function logoWidth() { return Math.min(W * 0.7, H * 0.45, 320); }

  var MORPH = 1.2, SOLID = 1.85, TAKEOFF = 1.75, END = 2.95;
  var CUT = 0.57; // au-dessus : les ailes ; au-dessous : le corps, d'un seul tenant

  // Où est l'aigle : il naît dans l'élan du bond, plane un temps, puis monte de plus en plus
  // vite en grandissant, comme s'il passait au-dessus de nous.
  function flight(t) {
    var go = clamp((t - TAKEOFF) / (END - TAKEOFF));
    var phase = (t - TAKEOFF) * Math.PI * 2 * 1.5;
    var beat = span(t, TAKEOFF - 0.15, TAKEOFF + 0.25);
    return {
      x: W / 2,
      y: H * 0.43 - unit * 0.3 * span(t, MORPH, TAKEOFF) - Math.pow(go, 2.3) * H * 0.82
        + Math.cos(phase) * unit * 0.07 * beat,
      w: logoWidth() * (0.9 + 0.1 * span(t, MORPH, SOLID) + Math.pow(go, 2) * 1.15),
      phase: phase, beat: beat, go: go
    };
  }

  // L'aile se courbe par lamelles : la pointe suit l'épaule avec un temps de retard.
  function lift(u, f) {
    return -Math.sin(f.phase - u * u * 1.5) * Math.pow(u, 1.4) * 0.46 * f.beat;
  }

  function eagle(f, alpha) {
    var w = f.w, h = w * logo.height / logo.width, top = f.y - h / 2, seam = top + h * CUT;
    var SLICES = 56, sw = logo.width / SLICES, dw = w / SLICES;
    ctx.globalAlpha = alpha;
    for (var i = 0; i < SLICES; i++) {
      var u0 = i / SLICES * 2 - 1, u1 = (i + 1) / SLICES * 2 - 1;
      // Une aile levée ou baissée paraît moins large : l'envergure se resserre un peu.
      var fold = 1 - 0.1 * Math.abs(Math.sin(f.phase)) * f.beat;
      var x0 = f.x + u0 * w / 2 * fold, x1 = f.x + u1 * w / 2 * fold;
      var y0 = lift(Math.abs(u0), f) * w * 0.62, y1 = lift(Math.abs(u1), f) * w * 0.7;
      ctx.save();
      ctx.transform((x1 - x0) / dw, (y1 - y0) / dw, 0, 1, x0, seam + y0);
      ctx.drawImage(logo, i * sw, 0, sw, logo.height * CUT, 0, -h * CUT, dw + 0.6, h * CUT + 0.5);
      ctx.restore();
    }
    ctx.drawImage(logo, 0, logo.height * CUT, logo.width, logo.height * (1 - CUT),
      f.x - w / 2, seam, w, h * (1 - CUT));
    ctx.globalAlpha = 1;
  }

  function strokes(list, alpha, width) {
    ctx.strokeStyle = "#fff";
    ctx.lineCap = "round";
    [0, 1, 2].forEach(function (tone) {
      ctx.globalAlpha = alpha * [0.45, 0.7, 0.95][tone];
      ctx.lineWidth = width * [1.7, 1.25, 0.85][tone];
      ctx.beginPath();
      for (var i = tone; i < N; i += 3) {
        var s = list[i];
        ctx.moveTo(s[0] - s[2] / 2, s[1] - s[3] / 2);
        ctx.lineTo(s[0] + s[2] / 2, s[1] + s[3] / 2);
      }
      ctx.stroke();
    });
    ctx.globalAlpha = 1;
  }

  function frame(t) {
    ctx.clearRect(0, 0, W, H);
    var width = Math.max(1, unit * 0.013);
    if (t <= MORPH || !targets) {
      strokes(deer(Math.min(t, MORPH)), span(t, 0, 0.3), width);
      return;
    }
    var f = flight(t), solid = span(t, SOLID - 0.28, SOLID - 0.04), gone = span(t, SOLID - 0.1, SOLID + 0.1);
    if (gone < 1) {
      var h = f.w * logo.height / logo.width;
      var from = deer(t); // le cerf continue son bond pendant qu'il se change
      strokes(from.map(function (s, i) {
        var goal = targets[i];
        // Le haut se transforme d'abord, puis la vague descend vers les sabots.
        var late = clamp((goal[1] * logo.width / logo.height) + 0.5) * 0.3;
        var k = smooth((t - MORPH - late * 0.5) / (SOLID - MORPH - 0.15));
        var u = Math.abs(goal[0]) * 2;
        var above = goal[1] * f.w < -h / 2 + h * CUT;
        var gx = f.x + goal[0] * f.w, gy = f.y + goal[1] * f.w + (above ? lift(u, f) * f.w * 0.7 : 0);
        var arc = Math.sin(k * Math.PI) * unit * 0.22 * goal[0];
        return [s[0] + (gx - s[0]) * k + arc, s[1] + (gy - s[1]) * k - Math.abs(arc) * 0.5,
          s[2] * (1 - k) + k * goal[0] * unit * 0.13, s[3] * (1 - k) - k * unit * 0.04];
      }), 1 - gone, width);
    }
    if (solid > 0) eagle(f, solid * (1 - span(f.go, 0.82, 1)));
  }

  var over = false, start = null;
  function end() {
    if (over) return;
    over = true;
    finish();
  }

  resize();
  window.addEventListener("resize", function () { if (!over) resize(); });
  // Essais : ?splash=1.8 fige l'animation à cet instant.
  var still = /[?&]splash=([\d.]+)/.exec(location.search);
  var calm = window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches;
  var seen = false;
  try { seen = sessionStorage.getItem("sr-splash") === "1"; sessionStorage.setItem("sr-splash", "1"); } catch (e) { /* stockage fermé */ }

  if (still) {
    img.addEventListener("load", function () { frame(Number(still[1])); });
    return;
  }
  // Une seule fois par ouverture : un rafraîchissement, ou le réglage « moins d'animations »,
  // montre le logo sans attendre.
  if (calm || seen) {
    img.addEventListener("load", function () {
      eagle({ x: W / 2, y: H * 0.43, w: logoWidth(), phase: 0, beat: 0 }, 1);
    });
    end();
    return;
  }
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
