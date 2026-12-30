// "Copy code" buttons for SportyBet codes.
document.addEventListener('click', function (e) {
  var btn = e.target.closest('.copy-code');
  if (!btn) return;
  var code = btn.dataset.code;
  function done(ok) {
    btn.textContent = ok ? 'Copied ✓' : 'Hold the code to copy';
    setTimeout(function () { btn.textContent = 'Copy code'; }, 2000);
  }
  function old() {
    var t = document.createElement('textarea');
    t.value = code; t.style.position = 'fixed'; t.style.opacity = '0';
    document.body.appendChild(t); t.select();
    var ok = false;
    try { ok = document.execCommand('copy'); } catch (err) { ok = false; }
    t.remove(); done(ok);
  }
  if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(code).then(function () { done(true); }, old);
  else old();
});
