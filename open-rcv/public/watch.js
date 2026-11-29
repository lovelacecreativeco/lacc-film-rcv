// Pages that wait on the organizer (thank-you, not open yet, results soon) check every 15 s.
// When voting opens they go to the ballot; when results are published they offer the results.
(function () {
  const me = document.currentScript || document.querySelector('script[src="/watch.js"]');
  if (!me) return;
  const id = me.dataset.poll, wasOpen = me.dataset.open === '1', hadResults = me.dataset.results === '1', thanks = me.dataset.thanks === '1';
  if (hadResults) return;
  const timer = setInterval(async () => {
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
  }, 15000);
})();
