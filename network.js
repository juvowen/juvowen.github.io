/* Interactive 3D version of the banner drawing.
   images/network.bin holds a solid built from images/network.jpg: its outline carried
   around the long axis, with its strokes and nodes filling the volume.
   Drag to turn it any way, pinch to zoom, double-click to reset.
   If anything here is unavailable, the still image simply stays in place. */
(async () => {
  const banner = document.querySelector(".banner");
  const canvas = banner && banner.querySelector("canvas");
  const gl = canvas && canvas.getContext("webgl2", { antialias: false, premultipliedAlpha: true });
  if (!gl) return;
  let buf;
  try {
    const res = await fetch("images/network.bin");
    if (!res.ok) return;
    buf = await res.arrayBuffer();
  } catch { return; }

  // ---- unpack
  const [nodeCount, edgeCount] = new Uint16Array(buf, 0, 2);
  const raw = new Int16Array(buf, 4, nodeCount * 4);
  const pairs = new Uint16Array(buf, 4 + nodeCount * 8, edgeCount * 2);
  const ink = new Uint8Array(buf, 4 + nodeCount * 8 + edgeCount * 4, edgeCount);
  const nodes = Float32Array.from(raw, (v, i) => v / (i % 4 === 3 ? 1000 : 16384));
  const edges = new Float32Array(edgeCount * 7);
  for (let i = 0; i < edgeCount; i++) {
    const a = pairs[i * 2] * 4, b = pairs[i * 2 + 1] * 4;
    edges.set([nodes[a], nodes[a + 1], nodes[a + 2], nodes[b], nodes[b + 1], nodes[b + 2], ink[i] / 255], i * 7);
  }

  // ---- shaders
  const common = `#version 300 es
    precision highp float;
    uniform mat3 uRot; uniform vec2 uHalf; uniform vec3 uPointer; uniform float uDpr, uScale;
    const float D = 3.2;
    // xy: device px from the centre, z: depth, w: closeness to the pointer
    vec4 place(vec3 p) {
      vec3 q = uRot * p;
      vec2 s = q.xy * uScale * D / (D - q.z);
      vec2 d = s - uPointer.xy;
      float near = uPointer.z * exp(-dot(d, d) / 0.03);
      s += d * near * 0.22;
      return vec4(s * uHalf.x, q.z, near);
    }
    float size(float z) { return uHalf.x / 1000.0 * uScale * (1.0 + z * 0.9); }
    float fade(float z) { return mix(0.22, 1.0, smoothstep(-0.42, 0.3, z)); }
  `;
  const lineVS = common + `
    layout(location=0) in vec2 corner;
    layout(location=1) in vec3 a; layout(location=2) in vec3 b; layout(location=3) in float w;
    out float vSide, vHalf, vAlpha;
    void main() {
      vec4 A = place(a), B = place(b), P = mix(A, B, corner.x);
      vec2 dir = B.xy - A.xy;
      dir /= max(length(dir), 1e-3);
      float wide = mix(0.8, 2.8, w * w) * size(P.z) * (1.0 + P.w * 0.6);
      vHalf = max(wide, 1.0) * 0.5;
      vSide = corner.y * (vHalf + 1.0);
      vAlpha = mix(0.10, 0.95, w) * fade(P.z) * mix(0.5, 1.0, min(wide, 1.0)) * (1.0 + P.w * 0.7);
      gl_Position = vec4((P.xy + vec2(-dir.y, dir.x) * vSide) / uHalf, 0.0, 1.0);
    }`;
  const lineFS = `#version 300 es
    precision highp float;
    uniform vec3 uInk; in float vSide, vHalf, vAlpha; out vec4 o;
    void main() {
      float a = min(vAlpha, 1.0) * clamp(vHalf + 0.5 - abs(vSide), 0.0, 1.0);
      o = vec4(uInk * a, a);
    }`;
  const dotVS = common + `
    layout(location=0) in vec4 n;
    out float vR, vAlpha;
    void main() {
      vec4 P = place(n.xyz);
      // size 0 marks a bend in a stroke, not a dot
      vR = n.w > 0.0 ? max(mix(0.7, 2.8, n.w) * size(P.z) * (1.0 + P.w * 0.8), 0.45 * uDpr) : 0.0;
      vAlpha = n.w > 0.0 ? fade(P.z) * mix(0.45, 1.0, n.w) : 0.0;
      gl_PointSize = vR * 2.0 + 2.0;
      gl_Position = vec4(P.xy / uHalf, 0.0, 1.0);
    }`;
  const dotFS = `#version 300 es
    precision highp float;
    uniform vec3 uInk; in float vR, vAlpha; out vec4 o;
    void main() {
      float d = length(gl_PointCoord - 0.5) * (vR * 2.0 + 2.0);
      float a = vAlpha * clamp(vR + 0.5 - d, 0.0, 1.0);
      o = vec4(uInk * a, a);
    }`;
  const program = (vs, fs) => {
    const p = gl.createProgram();
    for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
      const s = gl.createShader(type);
      gl.shaderSource(s, src); gl.compileShader(s); gl.attachShader(p, s);
    }
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) return null;
    const u = {};
    for (const n of ["uRot", "uHalf", "uPointer", "uDpr", "uScale", "uInk"]) u[n] = gl.getUniformLocation(p, n);
    return { p, u };
  };
  const lines = program(lineVS, lineFS), dots = program(dotVS, dotFS);
  if (!lines || !dots) return;

  const buffer = data => {
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
  };
  const attr = (i, size, stride, offset, divisor) => {
    gl.enableVertexAttribArray(i);
    gl.vertexAttribPointer(i, size, gl.FLOAT, false, stride, offset);
    gl.vertexAttribDivisor(i, divisor);
  };
  const lineVAO = gl.createVertexArray();
  gl.bindVertexArray(lineVAO);
  buffer(new Float32Array([0, -1, 0, 1, 1, -1, 1, 1])); attr(0, 2, 0, 0, 0);
  buffer(edges); attr(1, 3, 28, 0, 1); attr(2, 3, 28, 12, 1); attr(3, 1, 28, 24, 1);
  const dotVAO = gl.createVertexArray();
  gl.bindVertexArray(dotVAO);
  buffer(nodes); attr(0, 4, 0, 0, 0);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

  // ---- orientation: a 3x3 matrix, stored by rows, turned freely with no limits
  const mul = (a, b) => a.map((_, i) => {
    const r = i - i % 3, c = i % 3;
    return a[r] * b[c] + a[r + 1] * b[c + 3] + a[r + 2] * b[c + 6];
  });
  const about = (x, y, z) => {                     // rotation by the vector's length around it
    const t = Math.hypot(x, y, z);
    if (t < 1e-7) return [1, 0, 0, 0, 1, 0, 0, 0, 1];
    x /= t; y /= t; z /= t;
    const c = Math.cos(t), s = Math.sin(t), k = 1 - c;
    return [c + x * x * k, x * y * k - z * s, x * z * k + y * s,
            y * x * k + z * s, c + y * y * k, y * z * k - x * s,
            z * x * k - y * s, z * y * k + x * s, c + z * z * k];
  };
  const tidy = m => {                              // keep it a pure rotation despite rounding
    let [a, b, c, d, e, f] = m, l = Math.hypot(a, b, c);
    a /= l; b /= l; c /= l;
    const k = a * d + b * e + c * f;
    d -= k * a; e -= k * b; f -= k * c; l = Math.hypot(d, e, f);
    d /= l; e /= l; f /= l;
    return [a, b, c, d, e, f, b * f - c * e, c * d - a * f, a * e - b * d];
  };
  const FRONT = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  let rot = FRONT;
  const turn = (x, y) => { rot = tidy(mul(about(x, y, 0), rot)); };

  // ---- state
  const calm = matchMedia("(prefers-reduced-motion: reduce)");
  let vx = 0, vy = 0, spin = 0, zoom = 1, zoomTo = 1, fit = 1, home = false;
  let last = 0, frame = 0, visible = true, dpr = 1, inkColor = [0, 0, 0];
  let hover = 0, hoverTo = 0, px = 0, py = 0, tx = 0, ty = 0;
  const fingers = new Map();
  let moved = 0;

  const readColor = () => {
    inkColor = getComputedStyle(banner).color.match(/[\d.]+/g).slice(0, 3).map(v => v / 255);
  };
  const resize = () => {
    dpr = Math.min(devicePixelRatio || 1, 2);
    canvas.width = Math.round(canvas.clientWidth * dpr);
    canvas.height = Math.round(canvas.clientHeight * dpr);
    gl.viewport(0, 0, canvas.width, canvas.height);
  };
  const draw = () => {
    // when the long axis stands up, step back just enough to keep it all in the banner
    const up = rot[3], tall = Math.hypot(0.8 * up, 0.35 * Math.sqrt(1 - up * up)) * (1 + 0.25 * Math.abs(rot[6]));
    fit = Math.min(1, 0.93 * canvas.height / canvas.width / tall);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    for (const { p, u } of [lines, dots]) {
      gl.useProgram(p);
      gl.uniformMatrix3fv(u.uRot, true, rot);
      gl.uniform2f(u.uHalf, canvas.width / 2, canvas.height / 2);
      gl.uniform3f(u.uPointer, px, py, hover);
      gl.uniform1f(u.uDpr, dpr);
      gl.uniform1f(u.uScale, fit * zoom);
      gl.uniform3fv(u.uInk, inkColor);
    }
    gl.useProgram(lines.p); gl.bindVertexArray(lineVAO);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, edgeCount);
    gl.useProgram(dots.p); gl.bindVertexArray(dotVAO);
    gl.drawArrays(gl.POINTS, 0, nodeCount);
  };

  const tick = now => {
    frame = 0;
    const dt = Math.min((now - last) / 1000 || 0, 0.05);
    last = now;
    const ease = 1 - Math.exp(-dt * 9);
    hover += (hoverTo - hover) * ease;
    px += (tx - px) * ease; py += (ty - py) * ease;
    zoom += (zoomTo - zoom) * ease;

    if (home) {                                    // double-click: glide back to the front view
      const x = rot[7] - rot[5], y = rot[2] - rot[6], z = rot[3] - rot[1];
      const s = Math.hypot(x, y, z) / 2, angle = Math.atan2(s, (rot[0] + rot[4] + rot[8] - 1) / 2);
      if (angle < 0.004 || calm.matches) { rot = FRONT; home = false; spin = 0; }
      else {
        const k = -angle * (1 - Math.exp(-dt * 5)) / (2 * s || 1);
        rot = tidy(mul(s < 1e-3 ? about(0, -angle * 0.05, 0) : about(x * k, y * k, z * k), rot));
      }
    } else if (!fingers.size && !calm.matches) {
      turn(vx * dt, vy * dt);                      // momentum after a throw
      const drop = Math.exp(-dt * 1.1);
      vx *= drop; vy *= drop;
      // then keep rolling slowly around its own long axis
      spin += (0.22 - spin) * (1 - Math.exp(-dt * 0.8));
      rot = tidy(mul(rot, about(spin * dt, 0, 0)));
    }
    draw();
    const settling = home || Math.abs(hoverTo - hover) > 0.002 || Math.abs(zoomTo - zoom) > 0.001
      || Math.abs(tx - px) + Math.abs(ty - py) > 0.001;
    if (visible && (!calm.matches || fingers.size || settling)) wake();
  };
  const wake = () => { if (!frame) frame = requestAnimationFrame(tick); };

  // ---- input
  const point = e => {
    const r = canvas.getBoundingClientRect();
    tx = ((e.clientX - r.left) / r.width) * 2 - 1;
    ty = -(((e.clientY - r.top) / r.height) * 2 - 1) * (r.height / r.width);
    if (hover < 0.02) { px = tx; py = ty; }
  };
  const used = () => banner.classList.add("touched");
  const setZoom = z => { zoomTo = Math.max(0.6, Math.min(4, z)); used(); wake(); };
  const spread = () => { const [a, b] = [...fingers.values()]; return Math.hypot(a.x - b.x, a.y - b.y); };

  canvas.addEventListener("pointerdown", e => {
    if (e.button) return;
    try { canvas.setPointerCapture(e.pointerId); } catch {}
    fingers.set(e.pointerId, { x: e.clientX, y: e.clientY, t: e.timeStamp });
    vx = vy = spin = moved = 0; home = false;
    point(e); hoverTo = 0; wake();
  });
  canvas.addEventListener("pointermove", e => {
    point(e);
    const f = fingers.get(e.pointerId);
    if (f) {
      const before = fingers.size === 2 ? spread() : 0;
      const dx = e.clientX - f.x, dy = e.clientY - f.y, dt = Math.max((e.timeStamp - f.t) / 1000, 0.004);
      fingers.set(e.pointerId, { x: e.clientX, y: e.clientY, t: e.timeStamp });
      if (before) setZoom(zoomTo * spread() / before);
      else {
        const k = 4.2 / canvas.clientWidth;        // a drag across the banner turns it well past halfway
        turn(dy * k, dx * k);
        const cap = v => Math.max(-7, Math.min(7, v));
        vx += (cap(dy * k / dt) - vx) * 0.4;
        vy += (cap(dx * k / dt) - vy) * 0.4;
      }
      moved += Math.abs(dx) + Math.abs(dy);
      if (moved > 3) used();
    } else if (e.pointerType === "mouse") hoverTo = 1;
    wake();
  });
  const release = e => {
    const f = fingers.get(e.pointerId);
    if (!f) return;
    if (e.timeStamp - f.t > 90 || fingers.size > 1) vx = vy = 0;
    fingers.delete(e.pointerId);
    if (e.type === "pointerup" && e.pointerType === "mouse") hoverTo = 1;
    wake();
  };
  canvas.addEventListener("pointerup", release);
  canvas.addEventListener("pointercancel", release);
  canvas.addEventListener("pointerleave", () => { hoverTo = 0; wake(); });
  // trackpad pinch arrives as ctrl+wheel; a plain scroll is left to the page
  canvas.addEventListener("wheel", e => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    setZoom(zoomTo * Math.exp(-Math.max(-40, Math.min(40, e.deltaY)) * 0.012));
  }, { passive: false });
  const reset = () => { vx = vy = 0; home = true; zoomTo = 1; wake(); };
  canvas.addEventListener("dblclick", reset);
  canvas.addEventListener("keydown", e => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const step = { ArrowLeft: [0, -1], ArrowRight: [0, 1], ArrowUp: [-1, 0], ArrowDown: [1, 0] }[e.key];
    if (step) {
      home = false;
      if (calm.matches) turn(step[0] * 0.15, step[1] * 0.15);
      else { vx += step[0] * 0.8; vy += step[1] * 0.8; }
    } else if (e.key === "+" || e.key === "=") setZoom(zoomTo * 1.2);
    else if (e.key === "-") setZoom(zoomTo / 1.2);
    else if (e.key === "0" || e.key === "Home") reset();
    else return;
    e.preventDefault(); used(); wake();
  });

  new ResizeObserver(() => { resize(); draw(); }).observe(canvas);
  new IntersectionObserver(([e]) => { visible = e.isIntersecting; if (visible) { last = performance.now(); wake(); } }).observe(canvas);
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => { readColor(); draw(); });
  calm.addEventListener("change", wake);
  canvas.addEventListener("webglcontextlost", () => banner.classList.remove("live"));

  readColor(); resize(); draw();
  banner.classList.add("live");
  last = performance.now(); wake();
})();
