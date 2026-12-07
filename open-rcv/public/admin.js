// Admin helpers: confirm dialogs, the CSV drop zone, and live counts while a poll is open.
document.addEventListener('submit', e => {
  const msg = e.target.dataset && e.target.dataset.confirm;
  if (msg && !confirm(msg)) e.preventDefault();
}, true);
document.addEventListener('click', e => {
  const a = e.target.closest && e.target.closest('a[data-confirm]');
  if (a && !confirm(a.dataset.confirm)) e.preventDefault();
});

(function () {
  const zone = document.getElementById('upload-zone');
  if (!zone) return;
  const input = document.getElementById('csv-file');
  const label = document.getElementById('csv-filename');
  zone.addEventListener('click', () => input.click());
  zone.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); } });
  input.addEventListener('change', () => { if (input.files[0]) label.textContent = input.files[0].name; });
  zone.addEventListener('dragover', e => { e.preventDefault(); zone.classList.add('dragover'); });
  zone.addEventListener('dragleave', () => zone.classList.remove('dragover'));
  zone.addEventListener('drop', e => {
    e.preventDefault(); zone.classList.remove('dragover');
    if (e.dataTransfer.files[0]) {
      const dt = new DataTransfer();
      dt.items.add(e.dataTransfer.files[0]);
      input.files = dt.files;
      label.textContent = e.dataTransfer.files[0].name;
    }
  });
})();

// Keep counts and the ballot list current while voting is open, without
// reloading the page (so a half-typed form isn't lost).
// Pauses while the tab is hidden and stops after 30 minutes without input, so a tab left
// open for days can't use up the free plan's daily database reads.
if (document.body.dataset.live === '1') {
  let lastInput = Date.now();
  ['mousemove', 'keydown', 'touchstart', 'scroll'].forEach(ev => document.addEventListener(ev, () => { lastInput = Date.now(); }, { passive: true }));
  const timer = setInterval(async () => {
    if (document.hidden) return;
    if (Date.now() - lastInput > 30 * 60 * 1000) {
      clearInterval(timer);
      const note = document.createElement('div');
      note.className = 'flash success';
      note.textContent = 'Live updates paused after 30 minutes without activity. Reload to see new ballots.';
      document.querySelector('.container').prepend(note);
      return;
    }
    try {
      const r = await fetch(location.pathname, { cache: 'no-store' });
      if (!r.ok || r.redirected) return;
      const doc = new DOMParser().parseFromString(await r.text(), 'text/html');
      document.querySelectorAll('[data-live]').forEach(el => {
        if (el.contains(document.activeElement) && /INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName)) return;
        const fresh = doc.querySelector(`[data-live="${el.dataset.live}"]`);
        if (fresh && fresh.outerHTML !== el.outerHTML) el.replaceWith(fresh);
      });
    } catch (e) {}
  }, 8000);
}
