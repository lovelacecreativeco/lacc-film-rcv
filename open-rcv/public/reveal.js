// Projector reveal: places appear from last to first, one key press at a time.
(function () {
  const places = Array.from(document.querySelectorAll('.place')).sort((a, b) => b.dataset.place - a.dataset.place);
  if (!places.length) return;
  let shown = document.getElementById('stage').dataset.all === '1' ? places.length : 0;
  const publish = document.getElementById('publish');
  const hint = document.getElementById('hint');
  function draw() {
    places.forEach((el, i) => el.classList.toggle('on', i < shown));
    if (shown > 0) hint.classList.add('gone');
    if (publish) publish.classList.toggle('ready', shown >= places.length);
  }
  const next = () => { if (shown < places.length) { shown++; draw(); } };
  const back = () => { if (shown > 0) { shown--; draw(); } };
  document.addEventListener('keydown', e => {
    if ([' ', 'ArrowRight', 'ArrowDown', 'Enter', 'PageDown'].includes(e.key)) { e.preventDefault(); next(); }
    if (['Backspace', 'ArrowLeft', 'ArrowUp', 'PageUp'].includes(e.key)) { e.preventDefault(); back(); }
  });
  document.addEventListener('click', e => { if (!e.target.closest('form')) next(); });
  draw();
})();
