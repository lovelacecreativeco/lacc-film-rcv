// Step-by-step ballot: pick a favorite, then the next, then review and send.
(function () {
  const dataEl = document.getElementById('ballot-data');
  if (!dataEl) return;
  const D = JSON.parse(dataEl.textContent);
  const ENTRIES = D.order, DATA = D.entries, W = D.words;

  const ordinals = ['1st', '2nd', '3rd', '4th', '5th', '6th', '7th', '8th', '9th', '10th'];
  const pickLabels = [`What's your favorite ${W.entry}?`, "What's your second favorite?", 'Third favorite?', 'Fourth favorite?', 'Fifth favorite?'];
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // Order: random per ballot (so no entry wins by sitting on top), stable while
  // this voter moves between steps.
  let order = ENTRIES.slice();
  if (D.shuffle) {
    let saved = null;
    try { saved = JSON.parse(sessionStorage.getItem(D.orderKey) || 'null'); } catch (e) {}
    if (Array.isArray(saved) && saved.length === ENTRIES.length && saved.every(id => ENTRIES.includes(id))) {
      order = saved;
    } else {
      for (let i = order.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [order[i], order[j]] = [order[j], order[i]];
      }
      try { sessionStorage.setItem(D.orderKey, JSON.stringify(order)); } catch (e) {}
    }
  }
  const maxPicks = Math.min(D.topN, ENTRIES.length);

  let picks = [];      // entry ids, best first
  let editing = null;  // index of the pick being changed from the review screen

  const $ = id => document.getElementById(id);
  const stepView = $('step-view'), reviewView = $('review-view');
  const list = $('entry-list'), backBtn = $('back-btn'), doneBtn = $('done-btn');
  const submitBtn = $('submit-btn'), rankInput = $('ranking-input');

  $('ballot-form').addEventListener('submit', e => {
    if (picks.length === 0 || submitBtn.dataset.sent) { e.preventDefault(); return; }
    rankInput.value = JSON.stringify(picks);
    try { sessionStorage.setItem(D.orderKey + ':picks', JSON.stringify(picks)); } catch (e) {}
    submitBtn.dataset.sent = '1';
    submitBtn.textContent = 'Sending…';
    submitBtn.style.opacity = '0.6';
  });

  // Back from a failed send (or the browser's back-forward cache): unlock the button.
  window.addEventListener('pageshow', e => {
    if (e.persisted && submitBtn) { delete submitBtn.dataset.sent; submitBtn.textContent = 'Submit my ballot'; submitBtn.style.opacity = ''; }
  });

  const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

  function metaLine(f) {
    const parts = [];
    if (f.category && !D.shared.includes('category')) parts.push(`<span class="dot" style="background:${esc(f.color)}"></span>${esc(f.category)}`);
    if (f.tags && !D.shared.includes('tags')) parts.push(esc(f.tags));
    if (f.detail1 && !D.shared.includes('detail1')) parts.push(esc(f.detail1));
    if (f.detail2 && !D.shared.includes('detail2')) parts.push(esc(f.detail2));
    if (f.source) parts.push(esc(f.source));
    return parts.length ? `<div class="entry-meta">${parts.map((p, i) => `<span class="part">${i ? '<span class="sr-only">, </span>' : ''}${p}</span>`).join('')}</div>` : '';
  }

  const step = () => editing !== null ? editing : picks.length;

  function renderStep() {
    const s = step();
    $('pip-row').innerHTML = Array.from({ length: maxPicks }, (_, i) =>
      `<div class="step-pip${i < picks.length && i !== s ? ' done' : ''}${i === s ? ' active' : ''}"></div>`).join('');
    $('step-label').textContent = `Pick ${s + 1} of ${maxPicks}`;

    const shown = picks.filter((_, i) => i !== editing);
    const sofar = $('picks-so-far');
    sofar.style.display = shown.length ? '' : 'none';
    sofar.innerHTML = picks.map((id, i) => i === editing ? '' :
      `<div class="pick-tag ${i === 0 ? 'first-tag' : ''}"><div class="tag-num">${i + 1}</div><div class="tag-title">${esc(DATA[id].title)}</div></div>`).join('');

    $('pick-num').textContent = `${ordinals[s] || (s + 1) + 'th'} pick`;
    $('pick-label').textContent = pickLabels[s] || `Pick ${s + 1}`;
    $('pick-sub').textContent = editing !== null ? `Choose a ${W.entry} for this spot. Your other picks stay.`
      : s === 0 ? `Tap the ${W.entry} you liked most.` : 'Tap your next favorite, or review your picks.';

    const taken = new Set(shown);
    list.innerHTML = '';
    order.forEach(id => {
      if (taken.has(id)) return;
      const f = DATA[id];
      const div = document.createElement('div');
      div.className = 'entry-option' + (editing !== null && picks[editing] === id ? ' chosen' : '');
      div.setAttribute('role', 'button');
      div.setAttribute('tabindex', '0');
      div.setAttribute('aria-label', f.creator ? `${f.title} by ${f.creator}` : f.title);
      div.innerHTML = `<div class="pick-icon" aria-hidden="true"></div>
        <div class="entry-body"><div class="entry-title">${esc(f.title)}</div>
        ${f.creator ? `<div class="entry-creator">${esc(f.creator)}</div>` : ''}${metaLine(f)}</div>`;
      div.addEventListener('click', () => choose(id, div));
      div.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); choose(id, div); } });
      list.appendChild(div);
    });

    if (editing !== null) {
      backBtn.textContent = 'Cancel'; backBtn.style.display = '';
      doneBtn.style.display = 'none';
    } else {
      backBtn.textContent = '← Back'; backBtn.style.display = picks.length ? '' : 'none';
      doneBtn.textContent = `Done: review ${picks.length === 1 ? 'my pick' : picks.length + ' picks'}`;
      doneBtn.style.display = picks.length ? '' : 'none';
    }
  }

  function swapTo(fn) {
    const card = $('step-card');
    if (reduceMotion) { fn(); focusHeading('pick-label'); return; }
    card.style.transition = 'opacity 0.15s'; card.style.opacity = '0';
    setTimeout(() => {
      fn(); card.style.opacity = '1';
      card.scrollIntoView({ behavior: 'smooth', block: 'start' });
      focusHeading('pick-label');
    }, 150);
  }
  const focusHeading = id => { const h = $(id); if (h) h.focus({ preventScroll: true }); };

  function choose(id, el) {
    if (el) el.classList.add('chosen');
    if (editing !== null) { picks[editing] = id; editing = null; showReview(); return; }
    picks.push(id);
    if (picks.length >= maxPicks) showReview();
    else swapTo(renderStep);
  }

  backBtn.addEventListener('click', () => {
    if (editing !== null) { editing = null; showReview(); return; }
    picks.pop(); swapTo(renderStep);
  });
  doneBtn.addEventListener('click', showReview);

  function showReview() {
    stepView.style.display = 'none';
    reviewView.style.display = '';
    const rl = $('review-list');
    rl.innerHTML = picks.map((id, i) => {
      const f = DATA[id];
      return `<li class="review-item"><button type="button" class="review-row" data-step="${i}" aria-label="Change pick ${i + 1}: ${esc(f.title)}">
        <div class="review-num">${i + 1}</div>
        <div><div class="review-title">${esc(f.title)}</div>${f.creator ? `<div class="review-creator">${esc(f.creator)}</div>` : ''}</div>
        <span class="review-edit">Change</span></button></li>`;
    }).join('');
    rl.querySelectorAll('.review-row').forEach(btn => btn.addEventListener('click', () => {
      editing = parseInt(btn.dataset.step, 10);
      reviewView.style.display = 'none'; stepView.style.display = '';
      renderStep(); focusHeading('pick-label');
    }));
    rankInput.value = JSON.stringify(picks);
    submitBtn.disabled = picks.length === 0;
    focusHeading('review-heading');
    window.scrollTo({ top: 0, behavior: reduceMotion ? 'auto' : 'smooth' });
  }

  $('restart-btn').addEventListener('click', () => {
    picks = []; editing = null;
    reviewView.style.display = 'none'; stepView.style.display = '';
    renderStep(); focusHeading('pick-label');
  });

  // Sent back with an error (?retry=1): bring the voter's picks back, straight to the review.
  let restored = false;
  if (/[?&]retry=1/.test(location.search)) {
    try {
      const saved = JSON.parse(sessionStorage.getItem(D.orderKey + ':picks') || 'null');
      if (Array.isArray(saved) && saved.length && saved.every(id => ENTRIES.includes(id))) {
        picks = saved.slice(0, maxPicks); restored = true;
      }
    } catch (e) {}
  }
  if (restored) { renderStep(); showReview(); } else renderStep();
})();
