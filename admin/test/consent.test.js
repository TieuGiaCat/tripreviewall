require("./helpers");
const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { gateForConsent, CONSENT_DEFAULTS } = require("../src/ssr/generator");

const GA4 = `<script async src="https://www.googletagmanager.com/gtag/js?id=G-TEST123"></script>
<script>
  window.dataLayer = window.dataLayer || [];
  function gtag(){dataLayer.push(arguments);}
  gtag('js', new Date());
  gtag('config', 'G-TEST123');
</script>`;
const GTM = `<script>(function(w,d,s,l,i){w[l]=w[l]||[];w[l].push({'gtm.start':new Date().getTime(),event:'gtm.js'});var f=d.getElementsByTagName(s)[0],j=d.createElement(s);j.async=true;j.src='https://www.googletagmanager.com/gtm.js?id='+i;f.parentNode.insertBefore(j,f);})(window,document,'script','dataLayer','GTM-TEST');</script>
<noscript><iframe src="https://www.googletagmanager.com/ns.html?id=GTM-TEST"></iframe></noscript>`;
const PIXEL = `<script>!function(f,b,e,v,n,t,s){}(window,document,'script','https://connect.facebook.net/en_US/fbevents.js');fbq('init','1');</script>`;

test("Google tags stay executable (Consent Mode handles them)", () => {
  assert.equal(gateForConsent(GA4), GA4);
  const gtm = gateForConsent(GTM);
  assert.doesNotMatch(gtm, /text\/plain/);
  assert.doesNotMatch(gtm, /noscript/);
});

test("non-Google scripts are still gated until Accept", () => {
  assert.match(gateForConsent(PIXEL), /^<script type="text\/plain" data-consent="analytics">!function/);
});

function runDefaults({ stored = null, gpc = false } = {}) {
  const store = { trv_consent_v1: stored && JSON.stringify({ choice: stored }) };
  const ctx = { window: {}, navigator: { globalPrivacyControl: gpc }, localStorage: { getItem: (k) => store[k] || null }, JSON, Object };
  ctx.window = ctx;
  vm.runInNewContext(CONSENT_DEFAULTS.replace(/<\/?script>/g, ""), ctx);
  return ctx.dataLayer.map((a) => Array.from(a));
}

test("defaults: denied in EEA/UK/CH, granted elsewhere", () => {
  const calls = runDefaults();
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0].slice(0, 2), ["consent", "default"]);
  assert.equal(calls[0][2].analytics_storage, "denied");
  assert.ok(calls[0][2].region.includes("DE") && calls[0][2].region.includes("GB"));
  assert.equal(calls[1][2].analytics_storage, "granted");
  assert.equal(calls[1][2].region, undefined);
});

test("a saved Reject or Global Privacy Control turns everything off", () => {
  for (const calls of [runDefaults({ stored: "denied" }), runDefaults({ stored: "granted", gpc: true })]) {
    assert.deepEqual(calls[2].slice(0, 2), ["consent", "update"]);
    assert.equal(calls[2][2].ad_storage, "denied");
  }
});

test("a saved Accept grants everywhere", () => {
  assert.equal(runDefaults({ stored: "granted" })[2][2].analytics_storage, "granted");
});
