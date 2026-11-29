// Projector reveal: places appear from last to first, one key press at a time.
(function () {
  const places = Array.from(document.querySelectorAll('.place')).sort((a, b) => b.dataset.place - a.dataset.place);
  if (!places.length) return;
  let shown = 0;
  const hint = document.getElementById('hint');
  function draw() {
    places.forEach((el, i) => el.classList.toggle('on', i < shown));
    hint.style.visibility = shown >= places.length ? 'hidden' : 'visible';
  }
  const next = () => { if (shown < places.length) { shown++; draw(); } };
  const back = () => { if (shown > 0) { shown--; draw(); } };
  document.addEventListener('keydown', e => {
    if ([' ', 'ArrowRight', 'ArrowDown', 'Enter', 'PageDown'].includes(e.key)) { e.preventDefault(); next(); }
    if (['Backspace', 'ArrowLeft', 'ArrowUp', 'PageUp'].includes(e.key)) { e.preventDefault(); back(); }
  });
  document.addEventListener('click', next);
  draw();
})();
