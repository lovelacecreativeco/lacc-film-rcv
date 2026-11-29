// Draws a crisp, scalable QR code into an element. Uses the vendored qrcode-generator.
window.drawQr = function (el, text) {
  const q = qrcode(0, 'M');
  q.addData(text);
  q.make();
  el.innerHTML = q.createSvgTag({ cellSize: 8, margin: 0, scalable: true });
  const svg = el.querySelector('svg');
  if (svg) { svg.setAttribute('role', 'img'); svg.setAttribute('aria-label', el.getAttribute('aria-label') || 'QR code'); }
};
