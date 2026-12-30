// Refreshes the Results page once a minute while games are on, keeping opened slips open.
(function () {
  function refresh() {
    var box = document.getElementById('results-live');
    if (!box || box.dataset.poll !== '1' || document.hidden) return;
    fetch('/results', { credentials: 'same-origin' }).then(function (r) { return r.ok ? r.text() : null; }).then(function (html) {
      if (!html) return;
      var next = new DOMParser().parseFromString(html, 'text/html').getElementById('results-live');
      if (!next) return;
      box.querySelectorAll('details[open][data-key]').forEach(function (d) {
        next.querySelectorAll('details[data-key]').forEach(function (n) { if (n.dataset.key === d.dataset.key) n.open = true; });
      });
      box.replaceWith(document.importNode(next, true));
    }).catch(function () {});
  }
  setInterval(refresh, 60000);
  document.addEventListener('visibilitychange', refresh);
})();
