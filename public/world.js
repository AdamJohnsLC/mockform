// The world behind the landing page: a few thousand marks from an answer sheet that rebuild
// themselves into a new place for every part of the story. One draw call on the graphics card,
// nothing measured or laid out while scrolling.
var World = (function () {
  var N, TAU = Math.PI * 2, F = 11; // numbers kept for one mark: x y z, w h, turn, r g b, fill, alpha
  function rnd(seed) { return function () { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; }; }
  var BLUE = [.44, .64, .93], DEEP = [.12, .37, .75], INK = [.12, .19, .32], RED = [.72, .22, .18], PALE = [.33, .44, .62], WARM = [.96, .78, .42], WHITE = [.93, .96, 1];
  function put(a, i, x, y, z, w, h, turn, c, fill, alpha) { a.set([x, y, z, w, h, turn, c[0], c[1], c[2], fill, alpha], i * F); }

  var PLACES = [
    // 0. an answer sheet that reaches the horizon
    function (a, r) {
      var cols = Math.round(Math.sqrt(N * 1.25)), k, x, y, on;
      for (k = 0; k < N; k++) { x = k % cols; y = Math.floor(k / cols); on = r() < .24; put(a, k, (x - cols / 2) * .3, (y - N / cols * .36) * .3, 0, .1, .1, 0, on ? BLUE : PALE, on ? 1 : 0, on ? .95 : .6); }
    },
    // 1. sound: rows of bars, the waves run through them
    function (a, r) {
      var rows = 18, per = Math.floor(N / rows), k, z, x;
      for (k = 0; k < N; k++) { z = Math.min(rows - 1, Math.floor(k / per)); x = k - z * per; put(a, k, (x - per / 2) * ((11 + z * .7) / per), -1.7, -z * .62 + 2.2, 11 / per * .3, .05, 0, [.2 + z * .014, .66 - z * .016, .84], 1, .95 - z / rows * .72); }
    },
    // 2. pages of text hanging in the air
    function (a, r) {
      var P = [[3.1, .1, .4, 1.15], [-4.9, 1.2, -3.2, 1], [-1.6, -2.1, -4.6, 1], [5.9, 2.1, -4.2, 1], [1, 2.9, -6.2, 1.1], [-6.6, -1.8, -5, 1]], per = Math.floor(N / P.length), k = 0, p, x, y, w, line, g;
      for (p = 0; p < P.length; p++) for (x = 0, y = 0, line = 0; k < (p === P.length - 1 ? N : (p + 1) * per); k++) {
        w = .07 + r() * .2; if (x + w > 2.5) { x = 0; line++; y -= .125; if (line % 9 === 8) y -= .09; }
        g = P[p]; put(a, k, g[0] + (x + w / 2 - 1.25) * g[3], g[1] + 1.7 + y * g[3], g[2], w / 2 * g[3], .024 * g[3], 0, p === 0 && line > 9 && line < 12 ? [.93, .72, .13] : INK, 1, p === 0 ? .34 : .2);
        x += w + .055;
      }
    },
    // 3. handwriting: one long line of ink
    function (a, r) {
      var L = 4, per = N / L, k, l, t, q, amp, x, y, dx, dy, f = function (t, l) { q = t * 118 + l * 9; amp = .17 + .27 * Math.pow(Math.max(0, Math.sin(t * 31 + l * 5)), 4); return [(t - .5) * 11.5 + .2 * Math.cos(q) + .5 * amp * Math.sin(q), 2.2 - l * 1.42 + amp * Math.sin(q) + .05 * Math.sin(t * 9)]; };
      for (k = 0; k < N; k++) { l = Math.floor(k / per); t = (k - l * per) / per; x = f(t, l); y = f(t + 1 / per, l); dx = y[0] - x[0]; dy = y[1] - x[1]; put(a, k, x[0], x[1], -l * .25, Math.min(.12, Math.hypot(dx, dy) * .56), .014, Math.atan2(dy, dx), DEEP, 1, .62 - l * .06); }
    },
    // 4. two voices
    function (a, r) {
      for (var k = 0; k < N; k++) { var s = k % 2 ? 1 : -1, ring = Math.floor(Math.pow(r(), .75) * 22), n = r() * TAU, d = .45 + ring * .2; put(a, k, s * 2.7 + Math.cos(n) * d, Math.sin(n) * d, -ring * .05, .03, .03 + .02 * r(), n, s < 0 ? BLUE : WARM, 1, .95 - ring / 26); }
    },
    // 5. every question in its column: right below, wrong on top
    function (a, r) {
      var C = 11, W = 4, k = 0, c, i, tall, good;
      for (c = 0; c < C; c++) { tall = 17 + Math.floor(r() * 15); good = Math.round(tall * (.3 + c * .062)); for (i = 0; i < tall * W && k < N; i++, k++) { var y = Math.floor(i / W), ok = y < good; put(a, k, (c - C / 2 + .5) * .96 + (i % W - 1.5) * .155, -2.5 + y * .155, 0, .058, .058, 0, ok ? DEEP : RED, ok ? 1 : 0, ok ? .8 : .75); } }
      for (; k < N; k++) put(a, k, (r() - .5) * 16, (r() - .5) * 9, -4 - r() * 5, .03, .03, 0, PALE, 0, .22);
    },
    // 6. the test room, rows of desks with a screen on each
    function (a, r) {
      var SET = [[0, 0, .34, .2, PALE, 0, .8], [0, .1, .2, .022, WHITE, 1, .95], [0, -.33, .1, .085, PALE, 0, .7], [0, -.03, .13, .04, PALE, 1, .5]], per = SET.length, desks = Math.floor(N / per), cols = 22, k, d, s, x, y, free;
      for (k = 0; k < N; k++) { d = Math.min(desks - 1, Math.floor(k / per)); s = SET[k % per]; x = d % cols; y = Math.floor(d / cols); free = ((d * 7919) % 10) < 3; put(a, k, (x - cols / 2 + .5) * .92 + (x >= cols / 2 ? .5 : -.5), y * 1.05 - 6 + s[1], 0, s[2], s[3], 0, free ? BLUE : s[4], free && s[5] === 0 ? .0 : s[5], free ? 1 : s[6]); }
    },
  ];
  // How the camera stands in each place: tilt, turn, distance, right, up.
  var CAM = [[-1.08, 0, 7.2, 0, -.9], [.42, 0, 7.4, 0, -.1], [0, -.12, 6.6, 0, 0], [-.35, .16, 6.8, 0, 0], [0, 0, 6.6, 0, 0], [-.1, .1, 6.8, 0, 0], [-1.02, 0, 7.4, 0, -1.1]];
  var AIR = [[10, 20, 40], [5, 32, 46], [237, 241, 247], [225, 232, 242], [20, 27, 56], [245, 247, 250], [10, 20, 40]];

  var VERT = `#version 300 es
  in vec2 q; in vec3 pa, pb; in vec3 sa, sb; in vec3 ca, cb; in vec2 fa, fb; in float seed;
  uniform float t, time, ratio, rise; uniform int ka, kb; uniform vec3 cam; uniform vec2 shift;
  out vec2 v; out vec2 half_; out vec4 col; out float fill;
  void live(int k, inout vec3 p, inout vec3 s, inout vec2 f) {
    if (k == 0) p.z += sin(p.x * .9 + time * .7) * cos(p.y * .7 + time * .5) * .22;
    else if (k == 1) { float h = .06 + .5 * pow(abs(sin(p.x * 1.1 + p.z * .6 - time * 1.4) * sin(p.x * .37 - time * .5 + p.z)), 1.6) + .16 * abs(sin(p.x * 5.3 + time * 3. + p.z * 2.)); h *= rise; s.y = h; p.y += h; }
    else if (k == 2) p.y += sin(time * .35 + p.z * 2.) * .09;
    else if (k == 3) p.y += sin(p.x * .8 + time * .8) * .05;
    else if (k == 4) { float d = abs(p.x) - 2.7, r = length(vec2(d, p.y)); float side = step(0., p.x), turn = sin(time * .9) * (side * 2. - 1.); float w = pow(max(0., sin(r * 4.6 - time * 4.)), 4.) * smoothstep(-.2, .5, turn); s.x *= 1. + w * 2.2; f.y *= .35 + w * .9; }
    else if (k == 6) f.y *= .82 + .18 * sin(time * 1.3 + floor(p.x * 1.1) * 2.1 + floor(p.y) * 1.7);
  }
  void main() {
    vec3 a = pa, b = pb, A = sa, B = sb; vec2 g = fa, h = fb;
    live(ka, a, A, g); live(kb, b, B, h);
    float m = smoothstep(seed * .5, seed * .5 + .5, t), arc = sin(3.14159 * m);
    float w = seed * 40.;
    vec3 p = mix(a, b, m) + arc * vec3(sin(w) * 1.5, cos(w * 1.7) * 1.2, 1.1 + sin(w * 2.3) * 1.3);
    vec3 s = mix(A, B, m); s.xy *= 1. + arc * .5;
    float r = s.z + arc * sin(w * 3.) * 2.4; vec2 c = q * (s.xy + .012);
    c.x *= mix(1., cos(m * 6.28318), step(.4, fract(w)) * step(.001, arc));
    p.xy += vec2(c.x * cos(r) - c.y * sin(r), c.x * sin(r) + c.y * cos(r));
    float x = cos(cam.x), y = sin(cam.x); p = vec3(p.x, p.y * x - p.z * y, p.y * y + p.z * x);
    x = cos(cam.y); y = sin(cam.y); p = vec3(p.x * x + p.z * y, p.y, -p.x * y + p.z * x);
    float d = cam.z - p.z;
    gl_Position = vec4((p.x + shift.x) * 1.9 / ratio, (p.y + shift.y) * 1.9, 0., d);
    v = q * (s.xy + .012); half_ = s.xy; col = vec4(mix(ca, cb, m), mix(g.y, h.y, m) * smoothstep(.4, 1.6, d) * (1. - smoothstep(9., 17., d))); fill = mix(g.x, h.x, m);
    if (d < .3) gl_Position = vec4(2., 2., 2., 1.);
  }`;
  var FRAG = `#version 300 es
  precision highp float; in vec2 v; in vec2 half_; in vec4 col; in float fill; out vec4 o;
  void main() {
    float r = min(.02, min(half_.x, half_.y) * .6); vec2 k = abs(v) - half_ + r;
    float d = length(max(k, 0.)) + min(max(k.x, k.y), 0.) - r, e = fwidth(d) + 1e-5;
    float body = 1. - smoothstep(-e * .5, e * .5, d), ring = body * smoothstep(-e * .5, e * .5, d + .016 + e * .4);
    float al = col.a * mix(ring, body, clamp(fill, 0., 1.)); if (al < .004) discard;
    o = vec4(col.rgb * al, al);
  }`;

  function start(canvas) {
    var gl = null;
    try { gl = canvas.getContext("webgl2", { alpha: false, antialias: false, powerPreference: "low-power" }); } catch (e) {}
    if (!gl) return null;
    var small = Math.min(innerWidth, innerHeight) < 600; N = small ? 1500 : 2600;
    var sh = function (type, src) { var s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; };
    var P = gl.createProgram();
    try { gl.attachShader(P, sh(gl.VERTEX_SHADER, VERT)); gl.attachShader(P, sh(gl.FRAGMENT_SHADER, FRAG)); gl.linkProgram(P); if (!gl.getProgramParameter(P, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(P)); } catch (e) { console.error(String(e)); return null; }
    gl.useProgram(P); gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    var U = {}; ["t", "time", "ratio", "rise", "ka", "kb", "cam", "shift"].forEach(function (n) { U[n] = gl.getUniformLocation(P, n); });
    var at = function (n) { return gl.getAttribLocation(P, n); }, buf = function (data) { var b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW); return b; };
    buf(new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1])); gl.enableVertexAttribArray(at("q")); gl.vertexAttribPointer(at("q"), 2, gl.FLOAT, false, 0, 0);
    var r = rnd(77), seeds = new Float32Array(N), i; for (i = 0; i < N; i++) seeds[i] = r();
    buf(seeds); gl.enableVertexAttribArray(at("seed")); gl.vertexAttribPointer(at("seed"), 1, gl.FLOAT, false, 0, 0); gl.vertexAttribDivisor(at("seed"), 1);
    var bufs = PLACES.map(function (f, k) { var a = new Float32Array(N * F); f(a, rnd(k * 101 + 13)); return buf(a); });
    // The same attribute layout for "from" (a) and "to" (b).
    var LAY = [["p", 3, 0], ["s", 3, 3], ["c", 3, 6], ["f", 2, 9]], bound = "";
    function bind(a, b) {
      if (bound === a + "-" + b) return; bound = a + "-" + b;
      [["a", a], ["b", b]].forEach(function (e) { gl.bindBuffer(gl.ARRAY_BUFFER, bufs[e[1]]); LAY.forEach(function (l) { var n = at(l[0] + e[0]); gl.enableVertexAttribArray(n); gl.vertexAttribPointer(n, l[1], gl.FLOAT, false, F * 4, l[2] * 4); gl.vertexAttribDivisor(n, 1); }); });
    }
    var dpr = Math.min(window.devicePixelRatio || 1, small ? 1.5 : 1.25), W = 0, H = 0;
    function size() { W = Math.max(1, Math.round(innerWidth * dpr)); H = Math.max(1, Math.round(innerHeight * dpr)); canvas.width = W; canvas.height = H; gl.viewport(0, 0, W, H); }
    size(); window.addEventListener("resize", size);
    var api = {
      // where: 0 to 6 with everything between; look: the pointer, -1 to 1
      draw: function (where, time, look) {
        var a = Math.min(PLACES.length - 1, Math.floor(where)), b = Math.min(PLACES.length - 1, a + 1), t = where - a, e = t * t * (3 - 2 * t), mix = function (x, y) { return x + (y - x) * e; }, c = CAM[a].map(function (x, i) { return mix(x, CAM[b][i]); }), dusk = Math.max(0, Math.min(1, (t - .32) / .36)), air = AIR[a].map(function (x, i) { return (x + (AIR[b][i] - x) * dusk * dusk * (3 - 2 * dusk)) / 255; }), ratio = W / H;
        bind(a, b); gl.clearColor(air[0], air[1], air[2], 1); gl.clear(gl.COLOR_BUFFER_BIT);
        gl.uniform1f(U.t, t); gl.uniform1f(U.time, time); gl.uniform1f(U.ratio, ratio); gl.uniform1f(U.rise, 1); gl.uniform1i(U.ka, a); gl.uniform1i(U.kb, b);
        gl.uniform3f(U.cam, c[0] + look[1] * .05, c[1] + look[0] * .09, c[2] + (ratio < 1 ? 2.2 : 0)); gl.uniform2f(U.shift, c[3], c[4]);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
      },
      // A slow graphics card gets fewer pixels first, then fewer marks.
      ease: function () { if (dpr > .8) { dpr = dpr > 1 ? 1 : .7; size(); return true; } if (count > 900) { count = Math.round(count * .6); return true; } return false; },
    };
    var count = N;
    return api;
  }
  return { start: start, AIR: AIR };
})();
