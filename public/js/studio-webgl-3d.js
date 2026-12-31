/* ROIS Studio Mobile-Hardened GPU WebGL 3D Sculpture Engine v2 (Zero External Dependencies)
 * - 60fps WebGL PBR/Fresnel shaders + automatic real Canvas 2D 3D-projected mesh fallback (zero blank boxes on any phone/WebView)
 * - Automatic webglcontextlost recovery -> seamless Canvas 2D 3D fallback
 * - Native mobile touch-action: none + Pointer & Touch 360° inertial drag + tap shockwave pulse
 * - SPA / display:none tab-switch safe + Android Battery Saver / prefers-reduced-motion resilient
 * - Cobalt Carbon Blueprint metallic palette (toroid, crystal, liquid)
 */
(function () {
  'use strict';

  const REDUCED_MQ = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)');
  function isReduced() { return Boolean(REDUCED_MQ && REDUCED_MQ.matches); }

  const engines = [];
  let loopStarted = false;
  let globalListenersBound = false;

  const VS = `
    precision mediump float;
    attribute vec3 aPos;
    attribute vec3 aNorm;
    uniform mat4 uProj;
    uniform mat4 uModel;
    uniform float uTime;
    uniform float uPulse;
    uniform float uMorph;
    varying vec3 vNorm;
    varying vec3 vWorldPos;
    varying float vEnergy;
    void main() {
      vec3 pos = aPos;
      vec3 norm = aNorm;
      if (uMorph > 0.5) {
        float w = sin(pos.x * 3.4 + uTime * 1.9) * cos(pos.y * 3.4 - uTime * 1.5) * sin(pos.z * 3.4 + uTime * 1.2);
        float disp = (0.14 + uPulse * 0.16) * w;
        pos += norm * disp;
        vEnergy = w * 0.5 + 0.5;
      } else {
        float wave = sin(length(pos) * 5.0 - uTime * 3.2) * uPulse * 0.08;
        pos += norm * wave;
        vEnergy = uPulse;
      }
      vec4 wp = uModel * vec4(pos, 1.0);
      vWorldPos = wp.xyz;
      vNorm = normalize((uModel * vec4(norm, 0.0)).xyz);
      gl_Position = uProj * wp;
    }
  `;

  const FS = `
    precision mediump float;
    varying vec3 vNorm;
    varying vec3 vWorldPos;
    varying float vEnergy;
    uniform vec3 uBaseCol;
    uniform vec3 uKeyCol;
    uniform vec3 uRimCol;
    uniform float uTime;
    uniform float uPulse;
    void main() {
      vec3 N = normalize(vNorm);
      vec3 V = normalize(vec3(0.0, 0.0, 3.6) - vWorldPos);
      vec3 L1 = normalize(vec3(2.2, 2.5, 2.8));
      vec3 L2 = normalize(vec3(-2.6, -1.4, 1.8));
      vec3 L3 = normalize(vec3(0.0, 2.4, -2.2));

      float diff1 = max(dot(N, L1), 0.0);
      float diff2 = max(dot(N, L2), 0.0);
      vec3 H1 = normalize(L1 + V);
      vec3 H2 = normalize(L2 + V);
      float spec1 = pow(max(dot(N, H1), 0.0), 42.0);
      float spec2 = pow(max(dot(N, H2), 0.0), 28.0);
      float fresnel = pow(1.0 - max(dot(N, V), 0.0), 3.1);
      float topRim = max(dot(N, L3), 0.0) * 0.45;

      vec3 col = uBaseCol * (0.30 + diff1 * 0.55 + diff2 * 0.25);
      col += uKeyCol * (spec1 * 0.95 + fresnel * 0.75 + diff1 * 0.28);
      col += uRimCol * (spec2 * 0.85 + fresnel * 0.58 + topRim + vEnergy * 0.24);
      col += uRimCol * (uPulse * 0.42 * fresnel);

      float sheen = 0.04 * sin(vWorldPos.y * 14.0 - uTime * 2.2);
      col += vec3(sheen);

      gl_FragColor = vec4(col, 0.98);
    }
  `;

  function mat4Perspective(fovRad, aspect, near, far) {
    const f = 1.0 / Math.tan(fovRad / 2);
    const nf = 1 / (near - far);
    return new Float32Array([
      f / aspect, 0, 0, 0,
      0, f, 0, 0,
      0, 0, (far + near) * nf, -1,
      0, 0, (2 * far * near) * nf, 0
    ]);
  }

  function mat4Model(rx, ry, tz, sc) {
    const cx = Math.cos(rx), sx = Math.sin(rx);
    const cy = Math.cos(ry), sy = Math.sin(ry);
    return new Float32Array([
      cy * sc, sx * sy * sc, cx * sy * sc, 0,
      0, cx * sc, -sx * sc, 0,
      -sy * sc, sx * cy * sc, cx * cy * sc, 0,
      0, 0, tz, 1
    ]);
  }

  function buildTorusKnot(p = 2, q = 3, tubular = 96, radial = 16, R = 0.72, r = 0.24) {
    const pos = [], norm = [], idx = [];
    function curve(u) {
      const cu = Math.cos(u * p), su = Math.sin(u * p);
      const cq = Math.cos(u * q), sq = Math.sin(u * q);
      const rad = R + 0.28 * cq;
      return [rad * cu, rad * su, 0.32 * sq];
    }
    const eps = 0.001;
    for (let i = 0; i <= tubular; i++) {
      const u = (i / tubular) * Math.PI * 2;
      const c = curve(u);
      const c2 = curve(u + eps);
      const T = [c2[0] - c[0], c2[1] - c[1], c2[2] - c[2]];
      const tl = Math.hypot(T[0], T[1], T[2]) || 1;
      T[0] /= tl; T[1] /= tl; T[2] /= tl;
      const up = [0, 0, 1];
      let N = [T[1] * up[2] - T[2] * up[1], T[2] * up[0] - T[0] * up[2], T[0] * up[1] - T[1] * up[0]];
      const nl = Math.hypot(N[0], N[1], N[2]) || 1;
      N = [N[0] / nl, N[1] / nl, N[2] / nl];
      const B = [T[1] * N[2] - T[2] * N[1], T[2] * N[0] - T[0] * N[2], T[0] * N[1] - T[1] * N[0]];
      for (let j = 0; j <= radial; j++) {
        const v = (j / radial) * Math.PI * 2;
        const cv = Math.cos(v), sv = Math.sin(v);
        const nx = cv * N[0] + sv * B[0];
        const ny = cv * N[1] + sv * B[1];
        const nz = cv * N[2] + sv * B[2];
        pos.push(c[0] + r * nx, c[1] + r * ny, c[2] + r * nz);
        norm.push(nx, ny, nz);
      }
    }
    const stride = radial + 1;
    for (let i = 0; i < tubular; i++) {
      for (let j = 0; j < radial; j++) {
        const a = i * stride + j, b = (i + 1) * stride + j;
        const c = (i + 1) * stride + (j + 1), d = i * stride + (j + 1);
        idx.push(a, b, d, b, c, d);
      }
    }
    return { pos: new Float32Array(pos), norm: new Float32Array(norm), idx: new Uint16Array(idx) };
  }

  function buildSphere(lat = 26, lon = 34, rad = 0.94, faceted = false) {
    const pos = [], norm = [], idx = [];
    for (let i = 0; i <= lat; i++) {
      const th = (i / lat) * Math.PI;
      const st = Math.sin(th), ct = Math.cos(th);
      for (let j = 0; j <= lon; j++) {
        const ph = (j / lon) * Math.PI * 2;
        const nx = st * Math.cos(ph), ny = ct, nz = st * Math.sin(ph);
        const rr = faceted ? rad * (0.94 + 0.08 * Math.cos(i * 3.1) * Math.sin(j * 2.7)) : rad;
        pos.push(nx * rr, ny * rr, nz * rr);
        norm.push(nx, ny, nz);
      }
    }
    const stride = lon + 1;
    for (let i = 0; i < lat; i++) {
      for (let j = 0; j < lon; j++) {
        const a = i * stride + j, b = (i + 1) * stride + j;
        const c = (i + 1) * stride + (j + 1), d = i * stride + (j + 1);
        idx.push(a, b, d, b, c, d);
      }
    }
    return { pos: new Float32Array(pos), norm: new Float32Array(norm), idx: new Uint16Array(idx) };
  }

  function buildCrystal(rad = 0.94) {
    const s = buildSphere(7, 10, rad, true);
    const pos = [], norm = [], idx = [];
    for (let k = 0; k < s.idx.length; k += 3) {
      const i0 = s.idx[k] * 3, i1 = s.idx[k + 1] * 3, i2 = s.idx[k + 2] * 3;
      const a = [s.pos[i0], s.pos[i0 + 1], s.pos[i0 + 2]];
      const b = [s.pos[i1], s.pos[i1 + 1], s.pos[i1 + 2]];
      const c = [s.pos[i2], s.pos[i2 + 1], s.pos[i2 + 2]];
      const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
      const v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
      let nx = u[1] * v[2] - u[2] * v[1], ny = u[2] * v[0] - u[0] * v[2], nz = u[0] * v[1] - u[1] * v[0];
      const nl = Math.hypot(nx, ny, nz) || 1;
      nx /= nl; ny /= nl; nz /= nl;
      if (nx * a[0] + ny * a[1] + nz * a[2] < 0) { nx = -nx; ny = -ny; nz = -nz; }
      const base = pos.length / 3;
      pos.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
      norm.push(nx, ny, nz, nx, ny, nz, nx, ny, nz);
      idx.push(base, base + 1, base + 2);
    }
    return { pos: new Float32Array(pos), norm: new Float32Array(norm), idx: new Uint16Array(idx) };
  }

  function compile(gl, type, src) {
    const sh = gl.createShader(type);
    if (!sh) return null;
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) return null;
    return sh;
  }

  function getMoodColors(mood) {
    const dark = document.documentElement.classList.contains('dark');
    const focusOn = Boolean(window.__roisFocusActive);
    if (mood === 'deep' || focusOn) {
      return dark
        ? { base: [0.09, 0.14, 0.28], key: [0.28, 0.62, 1.0], rim: [0.16, 0.85, 0.68] }
        : { base: [0.10, 0.16, 0.30], key: [0.20, 0.50, 0.96], rim: [0.08, 0.76, 0.62] };
    }
    if (mood === 'energy') {
      return dark
        ? { base: [0.07, 0.16, 0.20], key: [0.16, 0.84, 0.64], rim: [0.30, 0.64, 1.0] }
        : { base: [0.09, 0.20, 0.24], key: [0.10, 0.72, 0.54], rim: [0.18, 0.48, 0.92] };
    }
    // Default / calm / cobalt: Electric Cobalt + Signal Cyan + Kinetic Emerald
    return dark
      ? { base: [0.10, 0.16, 0.28], key: [0.26, 0.60, 1.0], rim: [0.12, 0.84, 0.72] }
      : { base: [0.11, 0.18, 0.32], key: [0.22, 0.54, 0.98], rim: [0.08, 0.78, 0.74] };
  }

  function bindTouchAndPointer(canvas, state, triggerDraw) {
    canvas.style.cursor = 'grab';
    canvas.style.touchAction = 'none';
    canvas.style.userSelect = 'none';
    canvas.style.webkitUserSelect = 'none';
    canvas.style.webkitTouchCallout = 'none';

    let movedDist = 0;

    function start(x, y) {
      state.drag = true;
      state.lx = x;
      state.ly = y;
      movedDist = 0;
      canvas.style.cursor = 'grabbing';
    }

    function move(x, y) {
      const r = canvas.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        state.px = ((x - r.left) / r.width - 0.5) * 2;
        state.py = ((y - r.top) / r.height - 0.5) * 2;
      }
      if (state.drag) {
        const dx = x - state.lx;
        const dy = y - state.ly;
        movedDist += Math.hypot(dx, dy);
        state.vy = dx * 0.013;
        state.vx = dy * 0.013;
        state.ry += state.vy;
        state.rx += state.vx;
        state.lx = x;
        state.ly = y;
        triggerDraw();
      }
    }

    function end() {
      if (state.drag && movedDist < 8) {
        state.pulse = 1.0;
        triggerDraw();
      }
      state.drag = false;
      canvas.style.cursor = 'grab';
    }

    if ('PointerEvent' in window) {
      canvas.addEventListener('pointerdown', (e) => {
        if (e.button && e.button !== 0) return;
        start(e.clientX, e.clientY);
        if (canvas.setPointerCapture) {
          try { canvas.setPointerCapture(e.pointerId); } catch (_) {}
        }
      }, { passive: true });
      canvas.addEventListener('pointermove', (e) => {
        if (state.drag && e.pointerType === 'touch' && e.cancelable) e.preventDefault();
        move(e.clientX, e.clientY);
      }, { passive: false });
      canvas.addEventListener('pointerup', end, { passive: true });
      canvas.addEventListener('pointercancel', end, { passive: true });
    } else {
      canvas.addEventListener('mousedown', (e) => start(e.clientX, e.clientY));
      window.addEventListener('mousemove', (e) => move(e.clientX, e.clientY), { passive: true });
      window.addEventListener('mouseup', end, { passive: true });
    }

    // Explicit touchmove preventDefault for older iOS Safari / Android WebViews where touch-action alone may slip
    canvas.addEventListener('touchstart', (e) => {
      if (e.touches && e.touches.length === 1) {
        const t = e.touches[0];
        if (!('PointerEvent' in window)) start(t.clientX, t.clientY);
      }
    }, { passive: true });
    canvas.addEventListener('touchmove', (e) => {
      if (e.touches && e.touches.length === 1) {
        if (e.cancelable) e.preventDefault();
        if (!('PointerEvent' in window)) {
          const t = e.touches[0];
          move(t.clientX, t.clientY);
        }
      }
    }, { passive: false });
    canvas.addEventListener('touchend', () => {
      if (!('PointerEvent' in window)) end();
    }, { passive: true });

    canvas.addEventListener('click', () => {
      state.pulse = 1.0;
      triggerDraw();
    });
  }

  /* ---------- REAL CANVAS 2D 3D-PROJECTED FALLBACK RENDERER ---------- */
  function createCanvas2DStudio(canvas, sharedState) {
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    const meshes2d = {
      toroid: buildTorusKnot(2, 3, 44, 8, 0.72, 0.23),
      crystal: buildCrystal(0.95),
      liquid: buildSphere(12, 16, 0.88, false)
    };

    const st = sharedState || {
      shape: canvas.getAttribute('data-shape') || 'toroid',
      mood: canvas.getAttribute('data-mood') || 'cobalt',
      rx: 0.35, ry: 0.25, vx: 0, vy: 0, pulse: 0,
      drag: false, lx: 0, ly: 0, px: 0, py: 0
    };

    const inst = {
      canvas,
      mode: 'canvas2d',
      visible: true,
      setShape(s) { if (meshes2d[s]) { st.shape = s; st.pulse = 0.85; inst.draw(performance.now()); } },
      setMood(m) { st.mood = m; st.pulse = 0.7; inst.draw(performance.now()); },
      draw(now) {
        const rect = canvas.getBoundingClientRect();
        if (rect.width < 16 || rect.height < 16) return;
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const w = Math.round(rect.width), h = Math.round(rect.height);
        const pw = Math.round(w * dpr), ph = Math.round(h * dpr);
        if (canvas.width !== pw || canvas.height !== ph) { canvas.width = pw; canvas.height = ph; }

        ctx.save();
        ctx.scale(dpr, dpr);
        ctx.clearRect(0, 0, w, h);

        const running = Boolean(window.__roisFocusActive);
        const spd = isReduced() ? 0.45 : 1.0;
        if (!st.drag) {
          st.ry += ((running ? 0.012 : 0.0068) * spd) + st.vy * 0.92;
          st.rx += (0.28 + st.py * 0.22 - st.rx) * 0.04 + st.vx * 0.92;
          st.vx *= 0.9; st.vy *= 0.94;
          st.pulse *= 0.92;
        }

        const t = now * 0.001;
        const sc = Math.min(w, h) * 0.36 * (1 + Math.sin(t * 1.4) * 0.03 * spd + st.pulse * 0.07);
        const cx = w * 0.5, cy = h * 0.5;
        const mesh = meshes2d[st.shape] || meshes2d.toroid;
        const c = getMoodColors(st.mood);
        const cosX = Math.cos(st.rx), sinX = Math.sin(st.rx);
        const cosY = Math.cos(st.ry + st.px * 0.16), sinY = Math.sin(st.ry + st.px * 0.16);
        const isLiquid = st.shape === 'liquid';

        // Project vertices
        const vCount = mesh.pos.length / 3;
        const proj = new Float32Array(vCount * 3);
        for (let i = 0; i < vCount; i++) {
          let x = mesh.pos[i * 3], y = mesh.pos[i * 3 + 1], z = mesh.pos[i * 3 + 2];
          if (isLiquid) {
            const wv = Math.sin(x * 3.2 + t * 1.8) * Math.cos(y * 3.2 - t * 1.4) * Math.sin(z * 3.2 + t * 1.1);
            const d = 1 + (0.12 + st.pulse * 0.14) * wv;
            x *= d; y *= d; z *= d;
          }
          // Rotate Y then X
          const x1 = x * cosY + z * sinY;
          const z1 = -x * sinY + z * cosY;
          const y2 = y * cosX - z1 * sinX;
          const z2 = y * sinX + z1 * cosX;
          const persp = 3.2 / (3.2 - z2);
          proj[i * 3] = cx + x1 * sc * persp;
          proj[i * 3 + 1] = cy - y2 * sc * persp;
          proj[i * 3 + 2] = z2;
        }

        // Collect front-facing triangles
        const tris = [];
        const idx = mesh.idx;
        for (let k = 0; k < idx.length; k += 3) {
          const a = idx[k] * 3, b = idx[k + 1] * 3, d = idx[k + 2] * 3;
          const ax = proj[a], ay = proj[a + 1], az = proj[a + 2];
          const bx = proj[b], by = proj[b + 1], bz = proj[b + 2];
          const dx = proj[d], dy = proj[d + 1], dz = proj[d + 2];
          const cross = (bx - ax) * (dy - ay) - (by - ay) * (dx - ax);
          if (cross < 0) continue;
          tris.push({ ax, ay, bx, by, dx, dy, z: (az + bz + dz) / 3, cross });
        }
        tris.sort((p, q) => p.z - q.z);

        const maxCross = Math.max(1, sc * sc * 0.08);
        for (let i = 0; i < tris.length; i++) {
          const tr = tris[i];
          const lit = Math.max(0.15, Math.min(1, 0.35 + (tr.z + 1.1) * 0.38));
          const rim = Math.max(0, Math.min(1, 1 - Math.sqrt(Math.min(1, tr.cross / maxCross))));
          const rC = Math.min(255, Math.round((c.base[0] * 0.55 + c.key[0] * lit * 0.85 + c.rim[0] * (rim * 0.55 + st.pulse * 0.3)) * 255));
          const gC = Math.min(255, Math.round((c.base[1] * 0.55 + c.key[1] * lit * 0.85 + c.rim[1] * (rim * 0.55 + st.pulse * 0.3)) * 255));
          const bC = Math.min(255, Math.round((c.base[2] * 0.55 + c.key[2] * lit * 0.85 + c.rim[2] * (rim * 0.55 + st.pulse * 0.3)) * 255));
          ctx.beginPath();
          ctx.moveTo(tr.ax, tr.ay);
          ctx.lineTo(tr.bx, tr.by);
          ctx.lineTo(tr.dx, tr.dy);
          ctx.closePath();
          ctx.fillStyle = `rgb(${rC},${gC},${bC})`;
          ctx.fill();
          ctx.strokeStyle = `rgba(${Math.min(255, rC + 40)},${Math.min(255, gC + 50)},${Math.min(255, bC + 60)},0.26)`;
          ctx.lineWidth = 0.6;
          ctx.stroke();
        }
        ctx.restore();
      }
    };

    if (!sharedState) bindTouchAndPointer(canvas, st, () => inst.draw(performance.now()));
    canvas.__roisWebgl = inst;
    return inst;
  }

  /* ---------- PRIMARY GPU WEBGL RENDERER (WITH AUTO-FALLBACK) ---------- */
  function acquireGl(canvas) {
    const attempts = [
      ['webgl', { alpha: true, antialias: true, powerPreference: 'default' }],
      ['webgl', { alpha: true, antialias: false }],
      ['experimental-webgl', { alpha: true, antialias: false }],
      ['webgl2', { alpha: true, antialias: false }]
    ];
    for (let i = 0; i < attempts.length; i++) {
      try {
        const gl = canvas.getContext(attempts[i][0], attempts[i][1]);
        if (gl) return gl;
      } catch (_) {}
    }
    return null;
  }

  function createStudio(canvas) {
    const st = {
      shape: canvas.getAttribute('data-shape') || 'toroid',
      mood: canvas.getAttribute('data-mood') || 'cobalt',
      rx: 0.35, ry: 0.25, vx: 0, vy: 0, pulse: 0,
      drag: false, lx: 0, ly: 0, px: 0, py: 0
    };

    const gl = acquireGl(canvas);
    if (!gl) return createCanvas2DStudio(canvas);

    const vs = compile(gl, gl.VERTEX_SHADER, VS);
    const fs = compile(gl, gl.FRAGMENT_SHADER, FS);
    if (!vs || !fs) return createCanvas2DStudio(canvas);
    const prog = gl.createProgram();
    gl.attachShader(prog, vs); gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return createCanvas2DStudio(canvas);

    const meshes = {
      toroid: buildTorusKnot(2, 3, 96, 16, 0.72, 0.23),
      crystal: buildCrystal(0.95),
      liquid: buildSphere(26, 34, 0.88, false)
    };

    const buffers = {};
    Object.keys(meshes).forEach((k) => {
      const m = meshes[k];
      const pb = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, pb); gl.bufferData(gl.ARRAY_BUFFER, m.pos, gl.STATIC_DRAW);
      const nb = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, nb); gl.bufferData(gl.ARRAY_BUFFER, m.norm, gl.STATIC_DRAW);
      const ib = gl.createBuffer(); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, m.idx, gl.STATIC_DRAW);
      buffers[k] = { pb, nb, ib, count: m.idx.length };
    });

    const loc = {
      aPos: gl.getAttribLocation(prog, 'aPos'),
      aNorm: gl.getAttribLocation(prog, 'aNorm'),
      uProj: gl.getUniformLocation(prog, 'uProj'),
      uModel: gl.getUniformLocation(prog, 'uModel'),
      uTime: gl.getUniformLocation(prog, 'uTime'),
      uPulse: gl.getUniformLocation(prog, 'uPulse'),
      uMorph: gl.getUniformLocation(prog, 'uMorph'),
      uBaseCol: gl.getUniformLocation(prog, 'uBaseCol'),
      uKeyCol: gl.getUniformLocation(prog, 'uKeyCol'),
      uRimCol: gl.getUniformLocation(prog, 'uRimCol')
    };

    let fallback2d = null;
    let contextLost = false;

    const inst = {
      canvas,
      mode: 'webgl',
      visible: true,
      setShape(s) {
        if (buffers[s]) {
          st.shape = s;
          st.pulse = 0.85;
          inst.draw(performance.now());
        }
      },
      setMood(m) {
        st.mood = m;
        st.pulse = 0.7;
        inst.draw(performance.now());
      },
      draw(now) {
        if (contextLost || (gl.isContextLost && gl.isContextLost())) {
          if (!fallback2d) {
            // Replace canvas node with fresh 2D canvas if GPU evicted WebGL
            const clone = canvas.cloneNode(false);
            clone.dataset.webglMounted = '1';
            if (canvas.parentNode) {
              canvas.parentNode.replaceChild(clone, canvas);
              inst.canvas = clone;
              fallback2d = createCanvas2DStudio(clone, st);
              if (fallback2d) bindTouchAndPointer(clone, st, () => inst.draw(performance.now()));
            }
          }
          if (fallback2d) fallback2d.draw(now);
          return;
        }

        const rect = canvas.getBoundingClientRect();
        if (rect.width < 16 || rect.height < 16) return;
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const w = Math.round(rect.width), h = Math.round(rect.height);
        const pw = Math.round(w * dpr), ph = Math.round(h * dpr);
        if (canvas.width !== pw || canvas.height !== ph) { canvas.width = pw; canvas.height = ph; }

        gl.viewport(0, 0, pw, ph);
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
        gl.enable(gl.DEPTH_TEST);

        const running = Boolean(window.__roisFocusActive);
        const spd = isReduced() ? 0.45 : 1.0;
        if (!st.drag) {
          st.ry += ((running ? 0.0115 : 0.0062) * spd) + st.vy * 0.92;
          st.rx += (0.28 + st.py * 0.22 - st.rx) * 0.04 + st.vx * 0.92;
          st.vx *= 0.9; st.vy *= 0.94;
          st.pulse *= 0.93;
        }

        const buf = buffers[st.shape] || buffers.toroid;
        const c = getMoodColors(st.mood);
        const t = now * 0.001;
        const breathe = 1.0 + Math.sin(t * (running ? 2.6 : 1.3)) * 0.035 * spd + st.pulse * 0.06;

        gl.useProgram(prog);
        gl.bindBuffer(gl.ARRAY_BUFFER, buf.pb);
        gl.enableVertexAttribArray(loc.aPos);
        gl.vertexAttribPointer(loc.aPos, 3, gl.FLOAT, false, 0, 0);

        gl.bindBuffer(gl.ARRAY_BUFFER, buf.nb);
        gl.enableVertexAttribArray(loc.aNorm);
        gl.vertexAttribPointer(loc.aNorm, 3, gl.FLOAT, false, 0, 0);

        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, buf.ib);
        gl.uniformMatrix4fv(loc.uProj, false, mat4Perspective(0.76, w / h, 0.1, 20.0));
        gl.uniformMatrix4fv(loc.uModel, false, mat4Model(st.rx, st.ry + st.px * 0.18, -3.35, breathe));
        gl.uniform1f(loc.uTime, t);
        gl.uniform1f(loc.uPulse, st.pulse);
        gl.uniform1f(loc.uMorph, st.shape === 'liquid' ? 1.0 : 0.0);
        gl.uniform3fv(loc.uBaseCol, c.base);
        gl.uniform3fv(loc.uKeyCol, c.key);
        gl.uniform3fv(loc.uRimCol, c.rim);

        gl.drawElements(gl.TRIANGLES, buf.count, gl.UNSIGNED_SHORT, 0);
      }
    };

    bindTouchAndPointer(canvas, st, () => inst.draw(performance.now()));
    canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      contextLost = true;
    }, false);

    canvas.__roisWebgl = inst;
    return inst;
  }

  function redrawAllVisible() {
    const now = performance.now();
    for (let i = 0; i < engines.length; i++) {
      const eng = engines[i];
      if (!eng.canvas || !eng.canvas.isConnected) continue;
      const r = eng.canvas.getBoundingClientRect();
      if (r.width >= 16 && r.height >= 16) {
        eng.visible = true;
        eng.draw(now);
      }
    }
  }

  function mount() {
    document.querySelectorAll('canvas[data-rois-webgl]').forEach((canvas) => {
      if (canvas.dataset.webglMounted === '1') return;
      canvas.dataset.webglMounted = '1';
      const inst = createStudio(canvas);
      if (!inst) return;
      engines.push(inst);
      if ('IntersectionObserver' in window) {
        const io = new IntersectionObserver((es) => {
          es.forEach((e) => {
            inst.visible = e.isIntersecting;
            if (e.isIntersecting) inst.draw(performance.now());
          });
        }, { threshold: 0 });
        io.observe(canvas);
      }
      inst.draw(performance.now());
    });

    if (!globalListenersBound) {
      globalListenersBound = true;
      document.addEventListener('click', (e) => {
        const btn = e.target instanceof Element ? e.target.closest('[data-3d-shape],[data-3d-mood]') : null;
        if (!btn) return;
        const targetId = btn.getAttribute('data-3d-target');
        const canvas = targetId ? document.getElementById(targetId) : btn.closest('[data-3d-scope]')?.querySelector('canvas[data-rois-webgl]');
        if (!canvas || !canvas.__roisWebgl) return;
        const shape = btn.getAttribute('data-3d-shape');
        const mood = btn.getAttribute('data-3d-mood');
        if (shape) {
          canvas.__roisWebgl.setShape(shape);
          btn.parentElement?.querySelectorAll('[data-3d-shape]').forEach((b) => b.classList.toggle('is-active', b === btn));
        }
        if (mood) {
          canvas.__roisWebgl.setMood(mood);
          btn.parentElement?.querySelectorAll('[data-3d-mood]').forEach((b) => b.classList.toggle('is-active', b === btn));
        }
      });

      window.addEventListener('rois:theme-changed', redrawAllVisible);
      window.addEventListener('hashchange', () => setTimeout(redrawAllVisible, 60));
      window.addEventListener('resize', () => setTimeout(redrawAllVisible, 60), { passive: true });
      window.addEventListener('orientationchange', () => setTimeout(redrawAllVisible, 120));
      document.addEventListener('visibilitychange', () => {
        if (!document.hidden) redrawAllVisible();
      });
    }

    if (!loopStarted && engines.length > 0) {
      loopStarted = true;
      function tick(now) {
        if (!document.hidden) {
          for (let i = 0; i < engines.length; i++) {
            const eng = engines[i];
            if (!eng.canvas || !eng.canvas.isConnected) continue;
            const r = eng.canvas.getBoundingClientRect();
            // Dynamically draw whenever canvas has real on-screen geometry & is in viewport
            if (r.width >= 16 && r.height >= 16 && r.bottom > -40 && r.top < (window.innerHeight || 900) + 40) {
              eng.draw(now);
            }
          }
        }
        requestAnimationFrame(tick);
      }
      requestAnimationFrame(tick);
    }
  }

  window.__roisRemount3D = mount;
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount);
  else mount();
})();
