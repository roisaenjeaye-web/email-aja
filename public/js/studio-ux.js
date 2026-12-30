/* Email Aja Studio UX Engine — Theme Toggle (Dark Default), Command Palette, 3D Tilt, Spotlight & Password Toggle */
(function () {
  'use strict';

  var prefersReduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var isCoarse = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;

  function applyTheme(theme) {
    var dark = theme === 'dark';
    var el = document.documentElement;
    el.classList.toggle('dark', dark);
    el.dataset.theme = dark ? 'dark' : 'light';
    try { localStorage.setItem('rois_theme', dark ? 'dark' : 'light'); } catch (_) {}
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', dark ? '#070a10' : '#f8fafd');
    document.querySelectorAll('[data-theme-label]').forEach(function (n) {
      n.textContent = dark ? 'Terang' : 'Gelap';
    });
    document.querySelectorAll('[data-theme-sun]').forEach(function (n) {
      n.style.display = dark ? '' : 'none';
    });
    document.querySelectorAll('[data-theme-moon]').forEach(function (n) {
      n.style.display = dark ? 'none' : '';
    });
    try { window.dispatchEvent(new CustomEvent('rois:theme-changed', { detail: { dark: dark } })); } catch (_) {}
  }

  window.eaToggleTheme = function () {
    var dark = !document.documentElement.classList.contains('dark');
    applyTheme(dark ? 'dark' : 'light');
  };

  function initTheme() {
    var saved = null;
    try { saved = localStorage.getItem('rois_theme'); } catch (_) {}
    applyTheme(saved === 'dark' ? 'dark' : 'light');
    document.querySelectorAll('[data-action="toggle-theme"]').forEach(function (btn) {
      btn.addEventListener('click', window.eaToggleTheme);
    });
  }

  function initPasswordToggles() {
    document.querySelectorAll('[data-toggle-pw]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var input = document.getElementById(btn.getAttribute('data-toggle-pw'));
        if (!input) return;
        var show = input.type === 'password';
        input.type = show ? 'text' : 'password';
        btn.setAttribute('aria-pressed', show ? 'true' : 'false');
        btn.setAttribute('aria-label', show ? 'Sembunyikan password' : 'Tampilkan password');
        btn.classList.toggle('is-visible', show);
      });
    });
  }

  function initHeroSpotlight() {
    if (prefersReduced || isCoarse) return;
    document.querySelectorAll('.ea-studio-hero, .ea-auth-stage').forEach(function (hero) {
      hero.addEventListener('pointermove', function (e) {
        var r = hero.getBoundingClientRect();
        hero.style.setProperty('--mx', (e.clientX - r.left) + 'px');
        hero.style.setProperty('--my', (e.clientY - r.top) + 'px');
      }, { passive: true });
    });
  }

  function initTiltCards() {
    if (prefersReduced || isCoarse) return;
    document.querySelectorAll('.ea-tilt').forEach(function (card) {
      card.addEventListener('pointermove', function (e) {
        var r = card.getBoundingClientRect();
        if (!r.width || !r.height) return;
        var x = (e.clientX - r.left) / r.width - 0.5;
        var y = (e.clientY - r.top) / r.height - 0.5;
        card.style.transform = 'perspective(900px) rotateX(' + (-y * 4.5).toFixed(2) + 'deg) rotateY(' + (x * 4.5).toFixed(2) + 'deg)';
      }, { passive: true });
      card.addEventListener('pointerleave', function () {
        card.style.transform = '';
      }, { passive: true });
    });
  }

  function initCommandPalette() {
    var backdrop = document.getElementById('eaCmdBackdrop');
    var input = document.getElementById('eaCmdInput');
    var list = document.getElementById('eaCmdList');
    if (!backdrop || !input || !list) return;

    var lastFocus = null;
    var selectedIdx = 0;
    var filtered = [];

    function getItems() {
      var items = [
        { label: 'Home — Ringkasan Studio', meta: '#/home', hash: '#/home' },
        { label: 'Search — AI Universal & Cari Perusahaan', meta: '#/search', hash: '#/search' },
        { label: 'Daftar Target — Upload CSV / Paste', meta: '#/recipients', hash: '#/recipients' },
        { label: 'Tulis Email — Template & Lampiran PDF', meta: '#/composer', hash: '#/composer' },
        { label: 'Pengirim — SMTP & Pool Rotasi', meta: '#/smtp', hash: '#/smtp' },
        { label: 'Kirim & Monitor — Chunked Campaign', meta: '#/send', hash: '#/send' },
        { label: 'Riwayat Pengiriman (TiDB)', meta: '#/history', hash: '#/history' },
        { label: 'Database TiDB', meta: '#/database', hash: '#/database' }
      ];
      var adminLink = document.getElementById('navAdminLink');
      if (adminLink && !adminLink.classList.contains('hidden')) {
        items.push({ label: 'Panel Admin — Monitoring & Audit', meta: 'Admin · #/admin', hash: '#/admin' });
      }
      items.push({ label: 'Ganti Tema (Obsidian Gelap / Studio Terang)', meta: 'Tampilan', action: 'theme' });
      return items;
    }

    function run(item) {
      close();
      if (item.action === 'theme') {
        window.eaToggleTheme();
        return;
      }
      if (item.hash) window.location.hash = item.hash;
    }

    function render() {
      list.innerHTML = '';
      if (!filtered.length) {
        var empty = document.createElement('div');
        empty.className = 'ea-cmd-empty';
        empty.textContent = 'Tidak ada menu yang cocok.';
        list.appendChild(empty);
        return;
      }
      filtered.forEach(function (item, idx) {
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'ea-cmd-item';
        btn.setAttribute('role', 'option');
        btn.setAttribute('aria-selected', idx === selectedIdx ? 'true' : 'false');
        var l = document.createElement('span');
        l.textContent = item.label;
        var r = document.createElement('span');
        r.className = 'ea-cmd-meta';
        r.textContent = item.meta;
        btn.appendChild(l);
        btn.appendChild(r);
        btn.addEventListener('click', function () { run(item); });
        list.appendChild(btn);
      });
    }

    function open() {
      if (document.body.classList.contains('logged-out')) return;
      lastFocus = document.activeElement;
      backdrop.classList.add('open');
      input.value = '';
      filtered = getItems();
      selectedIdx = 0;
      render();
      setTimeout(function () { input.focus(); }, 10);
    }

    function close() {
      if (!backdrop.classList.contains('open')) return;
      backdrop.classList.remove('open');
      if (lastFocus && typeof lastFocus.focus === 'function') {
        try { lastFocus.focus(); } catch (_) {}
      }
    }

    window.eaOpenCmdPalette = open;
    document.querySelectorAll('[data-action="open-cmd"]').forEach(function (b) {
      b.addEventListener('click', open);
    });

    input.addEventListener('input', function () {
      var q = input.value.trim().toLowerCase();
      filtered = getItems().filter(function (it) {
        return (it.label + ' ' + it.meta).toLowerCase().includes(q);
      });
      selectedIdx = 0;
      render();
    });

    input.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        selectedIdx = Math.min(selectedIdx + 1, Math.max(0, filtered.length - 1));
        render();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        selectedIdx = Math.max(0, selectedIdx - 1);
        render();
      } else if (e.key === 'Enter' && filtered[selectedIdx]) {
        e.preventDefault();
        run(filtered[selectedIdx]);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        close();
      }
    });

    backdrop.addEventListener('click', function (e) {
      if (e.target === backdrop) close();
    });

    document.addEventListener('keydown', function (e) {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        if (backdrop.classList.contains('open')) close(); else open();
      } else if (e.key === 'Escape' && backdrop.classList.contains('open')) {
        e.preventDefault();
        close();
      }
    });
  }

  function boot() {
    initTheme();
    initPasswordToggles();
    initHeroSpotlight();
    initTiltCards();
    initCommandPalette();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
