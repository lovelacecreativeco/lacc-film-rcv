// Pages that wait on the organizer (thank-you, not open yet, results soon) check every 45 s,
// for at most 20 minutes, so a full room waiting doesn't eat the free plan's daily requests.
// When voting opens they go to the ballot; when results are published they offer the results.
(function () {
  const me = document.currentScript || document.querySelector('script[src="/watch.js"]');
  if (!me) return;
  const id = me.dataset.poll, wasOpen = me.dataset.open === '1', hadResults = me.dataset.results === '1', thanks = me.dataset.thanks === '1';
  if (hadResults) return;
  const started = Date.now();
  const timer = setInterval(async () => {
    if (Date.now() - started > 20 * 60 * 1000) { clearInterval(timer); return; }
    if (document.hidden) return;
    try {
      const r = await fetch(`/poll/${id}/state`, { cache: 'no-store' });
      if (!r.ok) return;
      const s = await r.json();
      if (s.results) {
        clearInterval(timer);
        if (thanks) {
          const slot = document.getElementById('watch-slot');
          if (slot) slot.innerHTML = `<a class="btn btn-primary" style="margin-top:1.25rem" href="/poll/${id}/results">See the results</a>`;
        } else location.href = `/poll/${id}/results`;
      } else if (!thanks && s.open !== wasOpen) {
        location.href = `/poll/${id}`;
      }
    } catch (e) {}
  }, 45000);
})();
