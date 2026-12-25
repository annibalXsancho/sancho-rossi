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
  // Repère : x vers sa gauche, y vers le haut, z vers l'avant.
  function skeleton(run, phase) {
    var bob = run * 0.09 * Math.sin(phase * 2);
    function p(x, y, z) { return [x, y + bob, z]; }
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
    // Pattes : au galop, l'avant et l'arrière travaillent en opposition.
    [[-1, 0.3, 0], [1, 0.3, 0.55], [-1, -0.44, Math.PI], [1, -0.44, Math.PI + 0.55]].forEach(function (leg) {
      var x = leg[0] * 0.17, z = leg[1], ph = phase + leg[2];
      var swing = run * 0.48 * Math.sin(ph), lift = run * 0.42 * Math.max(0, Math.cos(ph));
      var hip = p(x, -0.08, z);
      var knee = p(x, -0.52 + lift * 0.4, z + swing * 0.55 + (z > 0 ? 0.03 : -0.1));
      var foot = p(x, -1.02 + lift, z + swing * 1.25);
      bones.push([hip, knee, 0.1, 0.048], [knee, foot, 0.046, 0.024]);
    });
    return bones;
  }

  // Chaque trait est fixé une fois sur un os : position le long, autour et dans l'épaisseur.
  var N = 1400, grains = [];
  (function () {
    var bones = skeleton(0, 0), weights = bones.map(function (b) {
      var len = Math.hypot(b[1][0] - b[0][0], b[1][1] - b[0][1], b[1][2] - b[0][2]);
      return len * (b[2] + b[3]) + len * 0.035;
    });
    var total = weights.reduce(function (s, w) { return s + w; }, 0), bone = 0, acc = weights[0];
    for (var i = 0; i < N; i++) {
      while ((i + 0.5) / N * total > acc && bone < bones.length - 1) acc += weights[++bone];
      grains.push({ bone: bone, t: rnd(), a: rnd() * 6.283, r: Math.sqrt(rnd()), j: rnd(), delay: rnd() });
    }
  })();

  function smooth(v) { v = v < 0 ? 0 : v > 1 ? 1 : v; return v * v * (3 - 2 * v); }
  function span(t, from, to) { return smooth((t - from) / (to - from)); }

  // Point 3D → écran, après rotation du cerf sur lui-même.
  function project(x, y, z, yaw, dx) {
    var c = Math.cos(yaw), s = Math.sin(yaw);
    var rx = x * c + z * s, rz = -x * s + z * c, k = 6 / (6 - rz);
    return [W / 2 + (rx + dx) * unit * k, H * 0.45 - (y - 0.2) * unit * k];
  }

  // Position et direction de chaque trait sur le cerf, à l'instant t.
  function deer(t) {
    var run = span(t, 0.75, 1.15), turn = span(t, 0.8, 1.9);
    var yaw = turn * Math.PI * 0.8, dx = Math.sin(turn * Math.PI) * 0.35;
    var bones = skeleton(run, Math.max(0, t - 0.75) * 13);
    return grains.map(function (g) {
      var b = bones[g.bone], p = b[0], q = b[1];
      var ux = q[0] - p[0], uy = q[1] - p[1], uz = q[2] - p[2], len = Math.hypot(ux, uy, uz) || 1;
      ux /= len; uy /= len; uz /= len;
      // Deux perpendiculaires à l'os.
      var vx = uz, vy = 0, vz = -ux, vl = Math.hypot(vx, vz);
      if (vl < 1e-3) { vx = 1; vz = 0; vl = 1; }
      vx /= vl; vz /= vl;
      var wx = uy * vz - uz * vy, wy = uz * vx - ux * vz, wz = ux * vy - uy * vx;
      var rad = (b[2] + (b[3] - b[2]) * g.t) * g.r, ca = Math.cos(g.a) * rad, sa = Math.sin(g.a) * rad;
      var x = p[0] + ux * len * g.t + vx * ca + wx * sa;
      var y = p[1] + uy * len * g.t + vy * ca + wy * sa;
      var z = p[2] + uz * len * g.t + vz * ca + wz * sa;
      var at = project(x, y, z, yaw, dx), to = project(x + ux * 0.09, y + uy * 0.09, z + uz * 0.09, yaw, dx);
      var sx = to[0] - at[0], sy = to[1] - at[1];
      // Vu dans l'axe, un os n'a plus de longueur : le poil retombe.
      if (Math.hypot(sx, sy) < unit * 0.045) { sx = (g.j - 0.5) * unit * 0.03; sy = unit * 0.065; }
      return [at[0], at[1], sx, sy];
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
    targets = [];
    for (var i = 0; i < N; i++) targets.push(ink[Math.floor(rnd() * ink.length)]);
  };
  img.src = "assets/logo-t.png";

  function logoWidth() { return Math.min(W * 0.66, H * 0.45, 300); }

  // Les deux ailes battent autour du corps ; le bas du dessin reste d'un seul tenant.
  function eagle(cx, cy, w, flap) {
    var h = w * logo.height / logo.width, cut = 0.58, px = cx, py = cy - h / 2 + h * cut;
    [-1, 1].forEach(function (side) {
      ctx.save();
      ctx.translate(px, py);
      ctx.rotate(side * flap);
      ctx.scale(1 - Math.abs(flap) * 0.18, 1);
      var sx = side < 0 ? 0 : logo.width / 2;
      ctx.drawImage(logo, sx, 0, logo.width / 2, logo.height * cut,
        side < 0 ? -w / 2 : 0, -h * cut, w / 2 + 0.5, h * cut);
      ctx.restore();
    });
    ctx.drawImage(logo, 0, logo.height * cut, logo.width, logo.height * (1 - cut),
      px - w / 2, py, w, h * (1 - cut));
  }

  function strokes(list, t, alpha, width) {
    var boil = Math.floor(t * 12); // le trait « tremble » comme un dessin animé
    ctx.strokeStyle = "#fff";
    ctx.lineCap = "round";
    [0, 1, 2].forEach(function (tone) {
      ctx.globalAlpha = alpha * [0.45, 0.7, 0.95][tone];
      ctx.lineWidth = width * [1.7, 1.25, 0.85][tone];
      ctx.beginPath();
      for (var i = tone; i < N; i += 3) {
        var s = list[i], n = Math.sin(i * 12.9898 + boil * 78.233) * 1.1;
        ctx.moveTo(s[0] - s[2] / 2 + n, s[1] - s[3] / 2);
        ctx.lineTo(s[0] + s[2] / 2, s[1] + s[3] / 2 - n);
      }
      ctx.stroke();
    });
    ctx.globalAlpha = 1;
  }

  var MORPH = 1.75, LANDED = 2.45, LEAVE = 2.9, END = 3.6;

  function frame(t) {
    ctx.clearRect(0, 0, W, H);
    var width = Math.max(1, unit * 0.014), w = logoWidth(), cy = H * 0.43;
    if (t < MORPH || !targets) {
      strokes(deer(Math.min(t, MORPH)), t, span(t, 0, 0.3), width);
      return;
    }
    var morph = (t - MORPH) / (LANDED - MORPH);
    var solid = span(t, LANDED - 0.2, LANDED + 0.05);
    if (solid < 1) {
      var from = deer(MORPH);
      strokes(from.map(function (s, i) {
        var k = smooth(morph * 1.5 - grains[i].delay * 0.5), goal = targets[i];
        var swirl = Math.sin(k * Math.PI) * (grains[i].j - 0.5) * unit * 0.9;
        var gx = W / 2 + goal[0] * w, gy = cy + goal[1] * w;
        return [s[0] + (gx - s[0]) * k + swirl, s[1] + (gy - s[1]) * k - Math.abs(swirl) * 0.6,
          s[2] * (1 - k) + k * 5, s[3] * (1 - k) - k * 3];
      }), t, 1 - solid, width);
    }
    if (solid > 0) {
      var go = Math.max(0, (t - LEAVE) / (END - LEAVE));
      var flap = span(t, LANDED, LANDED + 0.15) * 0.17 * Math.sin((t - LANDED) * 15);
      ctx.globalAlpha = solid * (1 - span(go, 0.75, 1));
      eagle(W / 2 + go * go * W * 0.45, cy - go * go * H * 0.75 + Math.sin((t - LANDED) * 17) * 4,
        w * (1 - go * 0.55), flap);
      ctx.globalAlpha = 1;
    }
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
      var w = logoWidth();
      eagle(W / 2, H * 0.43, w, 0);
    });
    end();
    return;
  }
  splash.addEventListener("click", end);
  setTimeout(end, 5000); // onglet en arrière-plan : requestAnimationFrame ne tourne pas
  requestAnimationFrame(function step(now) {
    if (start === null) start = now;
    var t = (now - start) / 1000;
    if (!canvas.isConnected) return;
    frame(Math.min(t, END));
    if (t < END) requestAnimationFrame(step);
    else end();
  });
})();
