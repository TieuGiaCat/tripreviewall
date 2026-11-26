/* tripreviewall ad landing page.
   1. Logs every FareHarbor click with the site's existing endpoint (POST /api/log-click,
      same as js/article.js). The link itself goes straight to FareHarbor.
   2. On desktop, hides the sticky bar while the hero's own button is on screen. */
(function () {
  var tour = document.body.getAttribute("data-tour");
  document.addEventListener("click", function (e) {
    var a = e.target.closest && e.target.closest("a[data-fh]");
    if (!a || !tour) return;
    var url = "/api/log-click?tour=" + encodeURIComponent(tour) + "&platform=fareharbor";
    try {
      if (navigator.sendBeacon) navigator.sendBeacon(url);
      else fetch(url, { method: "POST", keepalive: true });
    } catch (err) { /* never block the booking click */ }
  });

  var sticky = document.getElementById("sticky");
  var hero = document.querySelector(".hero-actions");
  if (!sticky || !hero || !("IntersectionObserver" in window)) return;
  var desktop = window.matchMedia("(min-width: 900px)");
  new IntersectionObserver(function (entries) {
    var visible = entries[0].isIntersecting;
    sticky.classList.toggle("is-hidden", desktop.matches && visible);
    sticky.inert = desktop.matches && visible; // hidden bar must not take keyboard focus
  }).observe(hero);
})();
