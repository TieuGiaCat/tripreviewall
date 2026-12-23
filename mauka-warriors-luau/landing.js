/* tripreviewall ad landing page.
   1. Logs every FareHarbor click with the site's existing endpoint (POST /api/log-click,
      same as js/article.js), marked src=landing so the Analytics page counts landing-page
      clicks apart from tour-page clicks. The link itself goes straight to FareHarbor.
   2. On desktop, hides the sticky bar while the hero's own button is on screen.
   3. [data-copy-code] buttons copy the reader discount code. */
(function () {
  var tour = document.body.getAttribute("data-tour");
  function report(e) {
    if (e.type === "auxclick" && e.button !== 1) return; // middle-click opens a new tab
    var a = e.target.closest && e.target.closest("a[data-fh]");
    if (!a || !tour) return;
    var url = "/api/log-click?tour=" + encodeURIComponent(tour) + "&platform=fareharbor&src=landing";
    try {
      if (navigator.sendBeacon) navigator.sendBeacon(url);
      else fetch(url, { method: "POST", keepalive: true });
    } catch (err) { /* never block the booking click */ }
  }
  document.addEventListener("click", report);
  document.addEventListener("auxclick", report);

  document.addEventListener("click", function (e) {
    var btn = e.target.closest && e.target.closest("[data-copy-code]");
    if (!btn) return;
    var code = btn.getAttribute("data-copy-code");
    function done() {
      btn.textContent = "Copied";
      btn.classList.add("is-copied");
      setTimeout(function () { btn.textContent = "Copy code"; btn.classList.remove("is-copied"); }, 2000);
    }
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(code).then(done, function () {});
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
