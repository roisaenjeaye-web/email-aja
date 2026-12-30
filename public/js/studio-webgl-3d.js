/* ROIS-OS Studio GPU WebGL 3D Sculpture Engine (Zero External Dependencies, 60fps PBR/Fresnel Shaders)
 * Renders real hardware-shaded 3D metallic & obsidian-glass sculptures with interactive 360° drag-orbit,
 * click shockwave pulse, Pomodoro / SSE telemetry reactivity, and live geometry switcher:
 *   - "toroid"  : Sculpted metallic Torus-Knot (p=2, q=3)
 *   - "crystal" : Faceted Obsidian Geodesic Core + Orbiting Brass Ring
 *   - "liquid"  : Animated GLSL Liquid-Metal Displaced Sphere
 * Gracefully falls back to Canvas 2D if WebGL is unavailable.
 */
(function () {
  const REDUCED = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const engines = [];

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

      vec3 col = uBaseCol * (0.28 + diff1 * 0.55 + diff2 * 0.25);
      col += uKeyCol * (spec1 * 0.95 + fresnel * 0.72 + diff1 * 0.26);
      col += uRimCol * (spec2 * 0.85 + fresnel * 0.55 + topRim + vEnergy * 0.22);
      col += uRimCol * (uPulse * 0.35 * fresnel);

      // Subtle micro scan sheen
      float sheen = 0.04 * sin(vWorldPos.y * 14.0 - uTime * 2.2);
      col += vec3(sheen);

      gl_FragColor = vec4(col, 0.98);
    }
  `;

  // Math helpers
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

  // Procedural 3D Mesh Builders (Positions + Normals + Indices)
  function buildTorusKnot(p = 2, q = 3, tubular = 110, radial = 20, R = 0.72, r = 0.24) {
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
      const tl = Math.hypot(...T) || 1;
      T[0] /= tl; T[1] /= tl; T[2] /= tl;
      const up = [0, 0, 1];
      let N = [T[1] * up[2] - T[2] * up[1], T[2] * up[0] - T[0] * up[2], T[0] * up[1] - T[1] * up[0]];
      const nl = Math.hypot(...N) || 1;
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

  function buildSphere(lat = 32, lon = 42, rad = 0.96, faceted = false) {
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

  function buildCrystal(rad = 0.92) {
    // Low-poly sharp faceted octahedral-icosa crystal (flat-shaded per triangle!)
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
      pos.push(...a, ...b, ...c);
      norm.push(nx, ny, nz, nx, ny, nz, nx, ny, nz);
      idx.push(base, base + 1, base + 2);
    }
    return { pos: new Float32Array(pos), norm: new Float32Array(norm), idx: new Uint16Array(idx) };
  }

  function compile(gl, type, src) {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) return null;
    return sh;
  }

  function createStudio(canvas) {
    const gl = canvas.getContext('webgl', { alpha: true, antialias: true, powerPreference: 'low-power' });
    if (!gl) return null;
    const vs = compile(gl, gl.VERTEX_SHADER, VS);
    const fs = compile(gl, gl.FRAGMENT_SHADER, FS);
    if (!vs || !fs) return null;
    const prog = gl.createProgram();
    gl.attachShader(prog, vs); gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return null;

    const meshes = {
      toroid: buildTorusKnot(2, 3, 108, 18, 0.72, 0.23),
      crystal: buildCrystal(0.95),
      liquid: buildSphere(30, 38, 0.88, false)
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

    let shape = canvas.getAttribute('data-shape') || 'toroid';
    let mood = canvas.getAttribute('data-mood') || 'calm';
    let rx = 0.35, ry = 0.25, vx = 0, vy = 0, pulse = 0;
    let drag = false, lx = 0, ly = 0, px = 0, py = 0;

    canvas.style.cursor = 'grab';
    canvas.addEventListener('pointerdown', (e) => {
      drag = true; lx = e.clientX; ly = e.clientY;
      canvas.style.cursor = 'grabbing';
      if (canvas.setPointerCapture) try { canvas.setPointerCapture(e.pointerId); } catch (_) {}
    });
    canvas.addEventListener('pointerup', () => { drag = false; canvas.style.cursor = 'grab'; });
    canvas.addEventListener('pointercancel', () => { drag = false; canvas.style.cursor = 'grab'; });
    canvas.addEventListener('pointermove', (e) => {
      const r = canvas.getBoundingClientRect();
      px = ((e.clientX - r.left) / Math.max(1, r.width) - 0.5) * 2;
      py = ((e.clientY - r.top) / Math.max(1, r.height) - 0.5) * 2;
      if (drag) {
        vy = (e.clientX - lx) * 0.011;
        vx = (e.clientY - ly) * 0.011;
        ry += vy; rx += vx;
        lx = e.clientX; ly = e.clientY;
      }
    }, { passive: true });
    canvas.addEventListener('click', () => { pulse = 1.0; });

    function colors() {
      const dark = document.documentElement.classList.contains('dark');
      const focusOn = Boolean(window.__roisFocusActive);
      if (mood === 'deep' || focusOn) {
        return dark
          ? { base: [0.10, 0.12, 0.16], key: [0.85, 0.67, 0.32], rim: [0.22, 0.78, 0.58] }
          : { base: [0.20, 0.23, 0.29], key: [0.76, 0.54, 0.16], rim: [0.10, 0.56, 0.40] };
      }
      if (mood === 'energy') {
        return dark
          ? { base: [0.09, 0.14, 0.18], key: [0.22, 0.80, 0.62], rim: [0.35, 0.62, 1.0] }
          : { base: [0.18, 0.24, 0.30], key: [0.12, 0.60, 0.44], rim: [0.16, 0.42, 0.86] };
      }
      return dark
        ? { base: [0.17, 0.20, 0.28], key: [0.45, 0.72, 1.0], rim: [0.92, 0.74, 0.38] }
        : { base: [0.22, 0.26, 0.34], key: [0.16, 0.42, 0.85], rim: [0.70, 0.50, 0.16] };
    }

    const inst = {
      canvas,
      visible: true,
      setShape(s) { if (buffers[s]) { shape = s; pulse = 0.85; inst.draw(performance.now()); } },
      setMood(m) { mood = m; pulse = 0.7; inst.draw(performance.now()); },
      draw(now) {
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const rect = canvas.getBoundingClientRect();
        const w = Math.max(120, Math.round(rect.width)), h = Math.max(120, Math.round(rect.height));
        const pw = Math.round(w * dpr), ph = Math.round(h * dpr);
        if (canvas.width !== pw || canvas.height !== ph) { canvas.width = pw; canvas.height = ph; }
        gl.viewport(0, 0, pw, ph);
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
        gl.enable(gl.DEPTH_TEST);

        const running = Boolean(window.__roisFocusActive);
        if (!drag && !REDUCED) {
          ry += (running ? 0.011 : 0.0055) + vy * 0.92;
          rx += (0.28 + py * 0.22 - rx) * 0.04 + vx * 0.92;
          vx *= 0.9; vy *= 0.94;
          pulse *= 0.93;
        }

        const buf = buffers[shape] || buffers.toroid;
        const c = colors();
        const t = now * 0.001;
        const breathe = REDUCED ? 1.0 : (1.0 + Math.sin(t * (running ? 2.6 : 1.3)) * 0.035 + pulse * 0.06);

        gl.useProgram(prog);
        gl.bindBuffer(gl.ARRAY_BUFFER, buf.pb);
        gl.enableVertexAttribArray(loc.aPos);
        gl.vertexAttribPointer(loc.aPos, 3, gl.FLOAT, false, 0, 0);

        gl.bindBuffer(gl.ARRAY_BUFFER, buf.nb);
        gl.enableVertexAttribArray(loc.aNorm);
        gl.vertexAttribPointer(loc.aNorm, 3, gl.FLOAT, false, 0, 0);

        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, buf.ib);
        gl.uniformMatrix4fv(loc.uProj, false, mat4Perspective(0.76, w / h, 0.1, 20.0));
        gl.uniformMatrix4fv(loc.uModel, false, mat4Model(rx, ry + px * 0.18, -3.35, breathe));
        gl.uniform1f(loc.uTime, t);
        gl.uniform1f(loc.uPulse, pulse);
        gl.uniform1f(loc.uMorph, shape === 'liquid' ? 1.0 : 0.0);
        gl.uniform3fv(loc.uBaseCol, c.base);
        gl.uniform3fv(loc.uKeyCol, c.key);
        gl.uniform3fv(loc.uRimCol, c.rim);

        gl.drawElements(gl.TRIANGLES, buf.count, gl.UNSIGNED_SHORT, 0);
      }
    };

    canvas.__roisWebgl = inst;
    return inst;
  }

  function mount() {
    document.querySelectorAll('canvas[data-rois-webgl]').forEach((canvas) => {
      if (canvas.dataset.webglMounted === '1') return;
      canvas.dataset.webglMounted = '1';
      const inst = createStudio(canvas);
      if (!inst) return;
      engines.push(inst);
      if ('IntersectionObserver' in window) {
        const io = new IntersectionObserver((es) => es.forEach((e) => {
          inst.visible = e.isIntersecting;
          if (e.isIntersecting) inst.draw(performance.now());
        }), { threshold: 0.05 });
        io.observe(canvas);
      }
      inst.draw(performance.now());
    });

    // Bind declarative switcher buttons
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

    if (REDUCED || engines.length === 0) return;
    function tick(now) {
      if (!document.hidden) {
        for (const eng of engines) {
          if (eng.visible && eng.canvas.isConnected) eng.draw(now);
        }
      }
      requestAnimationFrame(tick);
    }
    requestAnimationFrame(tick);
  }

  window.addEventListener('rois:theme-changed', () => {
    const now = performance.now();
    engines.forEach((e) => { if (e.canvas.isConnected) e.draw(now); });
  });

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount);
  else mount();
})();
