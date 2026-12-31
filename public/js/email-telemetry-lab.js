/* Email Aja Editorial Telemetry Lab v4 — Live Outreach Relay Topology, Precision Gauges & $ tail -f Stream (CSP-Safe External Script) */
(function () {
  'use strict';

  if (typeof CanvasRenderingContext2D !== 'undefined' && !CanvasRenderingContext2D.prototype.roundRect) {
    CanvasRenderingContext2D.prototype.roundRect = function (x, y, w, h, r) {
      var rad = typeof r === 'number' ? r : (Array.isArray(r) ? r[0] : 0);
      this.moveTo(x + rad, y);
      this.arcTo(x + w, y, x + w, y + h, rad);
      this.arcTo(x + w, y + h, x, y + h, rad);
      this.arcTo(x, y + h, x, y, rad);
      this.arcTo(x, y, x + w, y, rad);
      this.closePath();
      return this;
    };
  }

  var REDUCED = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  function isDark() {
    return document.documentElement.classList.contains('dark');
  }

  /* ==================== 1. LIVE WIB CLOCK ==================== */
  function startWibClock() {
    var els = document.querySelectorAll('[data-wib-clock]');
    if (!els.length) return;
    function tick() {
      var txt = new Date().toLocaleTimeString('id-ID', { timeZone: 'Asia/Jakarta', hour12: false });
      els.forEach(function (el) { el.textContent = txt + ' WIB'; });
    }
    tick();
    setInterval(tick, 1000);
  }

  /* ==================== 2. TOPBAR PILL NAV SYNC ==================== */
  function syncPillNav() {
    var hash = (window.location.hash || '#/home').replace(/^#\/?/, '').split('?')[0] || 'home';
    document.querySelectorAll('.rt-pill-link[data-page]').forEach(function (a) {
      a.classList.toggle('is-active', a.getAttribute('data-page') === hash);
    });
  }

  /* ==================== 3. LIVE OUTREACH RELAY TOPOLOGY (Panel 01) ==================== */
  function mountRelayTopology() {
    var canvas = document.getElementById('eaRelayTopology');
    if (!canvas || canvas.dataset.rtMounted === '1') return;
    canvas.dataset.rtMounted = '1';
    var ctx = canvas.getContext('2d');
    if (!ctx) return;

    var clusters = [
      { id: 'search', label: 'ai-riset/', color: '#1d4ed8', darkColor: '#60a5fa', angle: -2.12, dist: 0.30, count: 7, hash: '#/search', meta: 'DeepSeek / Gemini AI' },
      { id: 'smtp', label: 'smtp-pool/', color: '#059669', darkColor: '#34d399', angle: -0.72, dist: 0.33, count: 6, hash: '#/smtp', meta: 'AES-256-GCM Pool' },
      { id: 'send', label: 'chunked/', color: '#0284c7', darkColor: '#22d3ee', angle: 0.42, dist: 0.34, count: 8, hash: '#/send', meta: '3/tick · 8s Budget' },
      { id: 'recipients', label: 'targets/', color: '#d97706', darkColor: '#fbbf24', angle: 2.38, dist: 0.31, count: 7, hash: '#/recipients', meta: 'CSV / TiDB List' },
      { id: 'composer', label: 'composer/', color: '#64748b', darkColor: '#94a3b8', angle: 1.56, dist: 0.33, count: 5, hash: '#/composer', meta: 'Templates & PDF' }
    ];

    var satellites = [];
    clusters.forEach(function (cl, ci) {
      for (var i = 0; i < cl.count; i++) {
        satellites.push({
          ci: ci,
          ang: (Math.PI * 2 * i) / cl.count + ci * 0.45,
          rad: 17 + ((i * 13) % 26),
          spd: (0.004 + (i % 4) * 0.0014) * (i % 2 === 0 ? 1 : -1),
          size: 2.2 + (i % 3) * 0.9
        });
      }
    });

    var packets = [];
    var pulseCount = 0;
    var hoverCluster = -1;
    var mx = -999, my = -999;

    for (var p = 0; p < 9; p++) {
      packets.push({ ci: p % clusters.length, t: (p * 0.13) % 1, dir: p % 3 === 0 ? -1 : 1, spd: 0.015 + (p % 4) * 0.003 });
    }

    canvas.addEventListener('pointermove', function (e) {
      var r = canvas.getBoundingClientRect();
      mx = e.clientX - r.left;
      my = e.clientY - r.top;
    }, { passive: true });
    canvas.addEventListener('pointerleave', function () { mx = -999; my = -999; hoverCluster = -1; }, { passive: true });
    canvas.addEventListener('click', function () {
      if (hoverCluster >= 0 && clusters[hoverCluster]) {
        window.location.hash = clusters[hoverCluster].hash;
      }
    });

    var statsEl = document.getElementById('eaTopoStats');

    function draw(now) {
      var rect = canvas.getBoundingClientRect();
      if (rect.width < 10 || rect.height < 10) return;
      var dpr = Math.min(window.devicePixelRatio || 1, 2);
      var w = Math.round(rect.width), h = Math.round(rect.height);
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      var dark = isDark();
      var compact = w < 480;
      var cx = w * (compact ? 0.50 : 0.57);
      var cy = h * 0.52;
      var t = now * 0.001;

      hoverCluster = -1;
      var cPos = clusters.map(function (cl, idx) {
        var rx = cx + Math.cos(cl.angle + (REDUCED ? 0 : Math.sin(t * 0.35 + idx) * 0.04)) * (w * (compact ? cl.dist * 0.96 : cl.dist));
        var ry = cy + Math.sin(cl.angle + (REDUCED ? 0 : Math.cos(t * 0.3 + idx) * 0.05)) * (h * 0.34);
        rx = Math.max(54, Math.min(w - 54, rx));
        ry = Math.max(36, Math.min(h - 36, ry));
        if (Math.hypot(mx - rx, my - ry) < 46) hoverCluster = idx;
        return { x: rx, y: ry, col: dark ? cl.darkColor : cl.color };
      });
      canvas.style.cursor = hoverCluster >= 0 ? 'pointer' : 'default';

      cPos.forEach(function (pt, idx) {
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.lineTo(pt.x, pt.y);
        ctx.strokeStyle = hoverCluster === idx ? pt.col : (dark ? 'rgba(148,163,184,0.18)' : 'rgba(15,23,42,0.12)');
        ctx.lineWidth = hoverCluster === idx ? 1.8 : 1;
        ctx.stroke();
      });

      satellites.forEach(function (s) {
        if (!REDUCED) s.ang += s.spd;
        var base = cPos[s.ci];
        var sx = base.x + Math.cos(s.ang) * s.rad;
        var sy = base.y + Math.sin(s.ang) * (s.rad * 0.72);
        ctx.beginPath();
        ctx.moveTo(base.x, base.y);
        ctx.lineTo(sx, sy);
        ctx.strokeStyle = dark ? 'rgba(148,163,184,0.12)' : 'rgba(15,23,42,0.08)';
        ctx.lineWidth = 0.7;
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(sx, sy, s.size, 0, Math.PI * 2);
        ctx.fillStyle = base.col + (hoverCluster === s.ci ? 'ee' : '88');
        ctx.fill();
      });

      packets.forEach(function (pk) {
        if (!REDUCED) pk.t += pk.spd;
        if (pk.t >= 1) { pk.t = 0; pk.ci = Math.floor(Math.random() * clusters.length); pulseCount++; }
        var base = cPos[pk.ci];
        var u = pk.dir > 0 ? pk.t : (1 - pk.t);
        ctx.beginPath();
        ctx.arc(cx + (base.x - cx) * u, cy + (base.y - cy) * u, 3, 0, Math.PI * 2);
        ctx.fillStyle = base.col;
        ctx.fill();
      });

      ctx.font = '600 10.5px "JetBrains Mono", monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      cPos.forEach(function (pt, idx) {
        var label = clusters[idx].label;
        var tw = ctx.measureText(label).width + 14;
        var th = 20;
        ctx.beginPath();
        ctx.roundRect(pt.x - tw / 2, pt.y - th / 2, tw, th, 6);
        ctx.fillStyle = dark ? '#0e131e' : '#ffffff';
        ctx.fill();
        ctx.strokeStyle = hoverCluster === idx ? pt.col : (dark ? 'rgba(148,163,184,0.3)' : 'rgba(15,23,42,0.18)');
        ctx.lineWidth = hoverCluster === idx ? 1.5 : 1;
        ctx.stroke();
        ctx.fillStyle = hoverCluster === idx ? pt.col : (dark ? '#e2e8f0' : '#0f172a');
        ctx.fillText(label, pt.x, pt.y + 0.5);
      });

      var pulse = REDUCED ? 0 : Math.sin(t * 2.4) * 3;
      ctx.beginPath();
      ctx.arc(cx, cy, 24 + pulse, 0, Math.PI * 2);
      ctx.fillStyle = dark ? 'rgba(59,130,246,0.16)' : 'rgba(29,78,216,0.11)';
      ctx.fill();
      ctx.beginPath();
      ctx.arc(cx, cy, 17, 0, Math.PI * 2);
      ctx.fillStyle = dark ? '#2563eb' : '#1d4ed8';
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.font = '800 11px "Urbanist", "Plus Jakarta Sans", sans-serif';
      ctx.fillText('E', cx, cy + 0.5);

      var hubTag = 'email-aja · hub';
      ctx.font = '600 9.5px "JetBrains Mono", monospace';
      var htw = ctx.measureText(hubTag).width + 12;
      ctx.beginPath();
      ctx.roundRect(cx - htw / 2, cy + 22, htw, 17, 5);
      ctx.fillStyle = dark ? '#151c2b' : '#ffffff';
      ctx.fill();
      ctx.strokeStyle = dark ? 'rgba(96,165,250,0.45)' : 'rgba(29,78,216,0.35)';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle = dark ? '#93c5fd' : '#1d4ed8';
      ctx.fillText(hubTag, cx, cy + 30.5);

      if (statsEl) {
        var totalNodes = satellites.length + clusters.length + 1;
        if (hoverCluster >= 0 && clusters[hoverCluster]) {
          var hc = clusters[hoverCluster];
          statsEl.textContent = hc.label + ' · ' + hc.meta + ' · klik untuk buka';
        } else {
          statsEl.textContent = 'nodes ' + totalNodes + ' · routes 5 · pulses ' + pulseCount;
        }
      }
    }

    draw(performance.now());
    function loop(now) {
      if (!document.hidden && canvas.isConnected) draw(REDUCED ? now * 0.45 : now);
      requestAnimationFrame(loop);
    }
    requestAnimationFrame(loop);
    window.addEventListener('rois:theme-changed', function () { draw(performance.now()); });
  }

  /* ==================== 4. PRECISION SPEEDOMETER GAUGES (Zero-Collision) ==================== */
  var gauges = {};
  function mountGauge(canvasId, initVal, unit, label) {
    var canvas = document.getElementById(canvasId);
    if (!canvas) return null;
    var ctx = canvas.getContext('2d');
    if (!ctx) return null;
    var state = { val: Math.max(0, Math.min(100, Number(initVal) || 0)) };

    function render() {
      var dpr = Math.min(window.devicePixelRatio || 1, 2);
      var w = 180, h = 128;
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      var dark = isDark();
      var cx = w / 2, cy = 72, r = 56;
      var startA = Math.PI * 0.86, endA = Math.PI * 2.14;
      var totalTicks = 28;

      for (var i = 0; i <= totalTicks; i++) {
        var frac = i / totalTicks;
        var a = startA + (endA - startA) * frac;
        var active = frac <= (state.val / 100);
        var col = frac < 0.30 ? (dark ? '#fb7185' : '#e11d48')
                : frac < 0.65 ? (dark ? '#fbbf24' : '#d97706')
                : (dark ? '#34d399' : '#059669');
        var inner = i % 7 === 0 ? r - 11 : r - 7;
        ctx.beginPath();
        ctx.moveTo(cx + Math.cos(a) * inner, cy + Math.sin(a) * inner);
        ctx.lineTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r);
        ctx.strokeStyle = active ? col : (dark ? 'rgba(148,163,184,0.22)' : 'rgba(15,23,42,0.14)');
        ctx.lineWidth = i % 7 === 0 ? 2.4 : 1.5;
        ctx.lineCap = 'round';
        ctx.stroke();
      }

      var na = startA + (endA - startA) * (state.val / 100);
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(cx + Math.cos(na) * (r - 15), cy + Math.sin(na) * (r - 15));
      ctx.strokeStyle = dark ? '#f1f5f9' : '#0f172a';
      ctx.lineWidth = 2.4;
      ctx.lineCap = 'round';
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(cx, cy, 4.5, 0, Math.PI * 2);
      ctx.fillStyle = dark ? '#60a5fa' : '#1d4ed8';
      ctx.fill();

      ctx.fillStyle = dark ? '#f1f5f9' : '#0f172a';
      ctx.font = '800 19px "Urbanist", "Plus Jakarta Sans", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(state.val.toFixed(0) + unit, cx, cy + 25);

      ctx.fillStyle = dark ? '#94a3b8' : '#64748b';
      ctx.font = '600 9.5px "JetBrains Mono", monospace';
      ctx.fillText(label, cx, cy + 41);
    }

    render();
    gauges[canvasId] = {
      set: function (v) { state.val = Math.max(0, Math.min(100, Number(v) || 0)); render(); },
      redraw: render
    };
    return gauges[canvasId];
  }

  /* ==================== 5. LIVE $ tail -f RELAY LOG & READINESS SYNC ==================== */
  function appendRelayLog(code, cls, msg, tag) {
    var box = document.getElementById('eaRelayLog');
    if (!box) return;
    var row = document.createElement('div');
    row.className = 'rt-log-line';
    var ts = new Date().toLocaleTimeString('id-ID', { timeZone: 'Asia/Jakarta', hour12: false });

    var sTs = document.createElement('span'); sTs.className = 'rt-log-ts'; sTs.textContent = ts;
    var sCode = document.createElement('span'); sCode.className = 'rt-log-code ' + cls; sCode.textContent = code;
    var sMsg = document.createElement('span'); sMsg.className = 'rt-log-msg'; sMsg.textContent = msg;
    var sTag = document.createElement('span'); sTag.className = 'rt-log-lat'; sTag.textContent = tag || '';

    row.appendChild(sTs); row.appendChild(sCode); row.appendChild(sMsg); row.appendChild(sTag);
    var head = box.querySelector('.rt-term-cmd');
    if (head && head.nextSibling) box.insertBefore(row, head.nextSibling);
    else box.appendChild(row);

    var lines = box.querySelectorAll('.rt-log-line');
    if (lines.length > 24) lines[lines.length - 1].remove();
  }

  function syncTelemetryFromDom() {
    var tEl = document.getElementById('homeStatTargets');
    var sEl = document.getElementById('homeStatSenders');
    var dEl = document.getElementById('homeStatDb');
    var targets = parseInt((tEl && tEl.textContent) || '0', 10) || 0;
    var senders = parseInt((sEl && sEl.textContent) || '0', 10) || 0;
    var dbText = ((dEl && dEl.textContent) || 'Off').trim();
    var dbOn = /aktif|on|ok|terhubung|online/i.test(dbText);

    var readyScore = (dbOn ? 34 : 0) + (senders > 0 ? 33 : 0) + (targets > 0 ? 33 : 0);
    if (gauges.eaReadyGauge) gauges.eaReadyGauge.set(readyScore);
    var poolPct = Math.min(100, senders * 25);
    if (gauges.eaPoolGauge) gauges.eaPoolGauge.set(poolPct);

    var legT = document.getElementById('eaLegTargets'); if (legT) legT.textContent = targets + ' target';
    var legS = document.getElementById('eaLegSenders'); if (legS) legS.textContent = senders + ' SMTP';
    var legD = document.getElementById('eaLegDb'); if (legD) legD.textContent = dbText;
  }

  /* ==================== 6. PANEL 00 QUICK COMMAND & AI PROMPT JUMP ==================== */
  function initCommandStrip() {
    var form = document.getElementById('eaQuickCmdForm');
    if (!form) return;
    var input = document.getElementById('eaQuickCmdInput');
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var q = (input && input.value ? input.value : '').trim();
      var low = q.toLowerCase();
      if (!q) {
        if (window.eaOpenCmdPalette) window.eaOpenCmdPalette();
        return;
      }
      if (/^(smtp|pengirim|pool|gmail)$/.test(low)) { window.location.hash = '#/smtp'; return; }
      if (/^(target|csv|penerima|excel)$/.test(low)) { window.location.hash = '#/recipients'; return; }
      if (/^(tulis|compose|template|lampiran|pdf)$/.test(low)) { window.location.hash = '#/composer'; return; }
      if (/^(kirim|send|campaign|monitor|chunk)$/.test(low)) { window.location.hash = '#/send'; return; }
      if (/^(riwayat|history|log)$/.test(low)) { window.location.hash = '#/history'; return; }
      if (/^(db|database|tidb)$/.test(low)) { window.location.hash = '#/database'; return; }

      // Otherwise treat as direct AI research prompt -> jump to #/search and prefill!
      window.location.hash = '#/search';
      appendRelayLog('AI', 'is-info', 'prefill prompt -> #/search: ' + q.slice(0, 48), 'ready');
      setTimeout(function () {
        var box = document.getElementById('aiPromptInput');
        if (box) { box.value = q; box.focus(); }
      }, 60);
      if (input) input.value = '';
    });
  }

  function boot() {
    startWibClock();
    syncPillNav();
    window.addEventListener('hashchange', function () {
      syncPillNav();
      var p = (window.location.hash || '#/home').replace(/^#\/?/, '');
      appendRelayLog('NAV', 'is-info', 'route -> #/' + (p || 'home'), 'ok');
    });

    mountRelayTopology();
    mountGauge('eaReadyGauge', 34, '%', 'WORKSPACE READY');
    mountGauge('eaPoolGauge', 0, '%', 'SMTP POOL LOAD');
    initCommandStrip();
    syncTelemetryFromDom();

    // Observe real app.js stat updates so gauges & terminal mirror live state cleanly
    var obs = new MutationObserver(function () { syncTelemetryFromDom(); });
    ['homeStatTargets', 'homeStatSenders', 'homeStatDb'].forEach(function (id) {
      var el = document.getElementById(id);
      if (el) obs.observe(el, { childList: true, characterData: true, subtree: true });
    });

    window.addEventListener('rois:theme-changed', function () {
      Object.values(gauges).forEach(function (g) { if (g && g.redraw) g.redraw(); });
    });

    // Guarantee instant canvas redraw on any class/data-theme change (bulletproof against listener order)
    var themeObs = new MutationObserver(function () {
      Object.values(gauges).forEach(function (g) { if (g && g.redraw) g.redraw(); });
    });
    themeObs.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-theme'] });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
