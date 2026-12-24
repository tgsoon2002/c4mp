// Shows or hides parts of a page at a release time.
// data-release="<time>": hidden in the HTML, shown from that time on.
// data-until="<time>": shown until that time, then hidden.
(function () {
  var now = Date.now();
  document.querySelectorAll('[data-release]').forEach(function (el) {
    if (now >= Date.parse(el.getAttribute('data-release'))) el.hidden = false;
  });
  document.querySelectorAll('[data-until]').forEach(function (el) {
    if (now >= Date.parse(el.getAttribute('data-until'))) el.hidden = true;
  });
})();
