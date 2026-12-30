(function () {
  try {
    var t = localStorage.getItem('rois_theme');
    t = (t === 'light' || t === 'dark') ? t : 'dark';
    document.documentElement.classList.toggle('dark', t === 'dark');
    document.documentElement.dataset.theme = t;
  } catch (e) {}
})();
