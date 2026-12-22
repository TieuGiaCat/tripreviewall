const test = require("node:test");
const assert = require("node:assert/strict");
const { siteIdentityLd, articleAuthorLd } = require("../src/ssr/sharedHtml");
const { DEFAULT_SITE_INFO } = require("../src/siteConfig");
const { renderHomeHtml } = require("../src/ssr/homeTemplate");
const { renderPostPageHtml } = require("../src/ssr/postTemplate");
const { toPostPublicShape } = require("../src/routes/publicApi");

const ld = (html) => [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1]));

test("home page says who runs the site", () => {
  const [org, site] = ld(renderHomeHtml([], [], {}, {}))[0]["@graph"];
  assert.equal(org.parentOrganization.name, DEFAULT_SITE_INFO.operatorName);
  assert.deepEqual([org.address.addressLocality, org.address.addressRegion, org.address.postalCode], ["Honolulu", "HI", "96817"]);
  assert.equal(site.publisher["@id"], org["@id"]);
});

test("an address in another format is left out, not guessed", () => {
  assert.equal(siteIdentityLd({ address: "Hanoi, Vietnam" })["@graph"][0].address, undefined);
});

test("a team is an organization, a named author is a person", () => {
  assert.equal(articleAuthorLd("The Honest Guide editorial team")["@type"], "Organization");
  assert.equal(articleAuthorLd("Jane Doe")["@type"], "Person");
  assert.deepEqual(articleAuthorLd("x team", { name: "Jane Doe", roleTitle: "Editor" }), { "@type": "Person", name: "Jane Doe", jobTitle: "Editor" });
  const post = toPostPublicShape({ slug: "a", data: { title: "A", body: "<p>x</p>" } });
  const article = ld(renderPostPageHtml(post, null, [], { name: "Jane Doe" })).find((o) => o["@type"] === "Article");
  assert.equal(article.author.name, "Jane Doe");
});
