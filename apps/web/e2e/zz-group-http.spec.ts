// T-306 / T-307 (docs/specs/group-view.md 16 tests 1 - 4, 6): the combined "group" view at HTTP level, no browser. WRITTEN, NOT RUN by the builder (the e2e server refuses to
// start while apps/web/.env.local exists; Saurabh runs it, see .agent/pr/T-306.md).
//
// Two parts:
//  * Default run (the e2e server has no GROUP_VIEW_NAME and only PKG enabled): the option does not exist. `/group` is not a 404 (reserved segment), signed out it goes to sign-in,
//    signed in it goes back to `/`, and no company page links to it.
//  * Group ON (run with E2E_GROUP_VIEW=1, which scripts/e2e-server.mjs turns into GROUP_VIEW_NAME="Sample Group" and ENABLED_LANES=NC,PKG for the TEST server only; this spec
//    enables the synthetic NC lane in the LOCAL database for its duration): the owner (member of NC, PKG and the separate-plane lane in the seed) sees the group first in the
//    company list, `/group` renders, no separate-plane lane appears anywhere, and a person with one company is sent to `/`.
// Named zz- so it runs after the browser specs, which enrol the authenticators it reuses (api-session.ts). Local database only, synthetic data only.
import { expect, request, test } from "@playwright/test";
import { aal2Cookie } from "./api-session";
import { sql } from "../scripts/e2e-sql.mjs";

const KEY = process.env.E2E_SUPABASE_PUBLISHABLE_KEY ?? ""; // set by scripts/e2e-reset.mjs from the local stack
const OWNER = "owner@example.test"; // owner of every seeded lane
const GROUP_ON = process.env.E2E_GROUP_VIEW === "1";

test.describe.configure({ mode: "serial" });
test.beforeEach(() => {
  test.skip(test.info().project.name !== "desktop", "HTTP-level checks run once");
});
test.setTimeout(120_000);

async function client(cookie?: string) {
  return request.newContext({ baseURL: "http://127.0.0.1:3100", maxRedirects: 0, extraHTTPHeaders: cookie ? { cookie } : {} });
}

// Every group page answers 200 with an in-document redirect while streaming (the layout and page run inside Suspense), as `/` does.
const redirectsTo = (html: string, to: string) => new RegExp(`NEXT_REDIRECT;replace;${to};|url=${to}["&]`).test(html);

/** The position of `needle` in `html`, failing with a clear message (never a silent -1). */
function positionOf(html: string, needle: string): number {
  const i = html.indexOf(needle);
  expect(i, `the page has no link ${needle}`).toBeGreaterThan(-1);
  return i;
}

test("signed out: /group is not a 404 and goes to sign-in with the page to return to", async () => {
  const c = await client();
  const res = await c.get("/group");
  expect(res.status()).toBe(307);
  expect(res.headers().location).toContain("/sign-in");
  expect(decodeURIComponent(res.headers().location ?? "")).toContain("next=/group");
  await c.dispose();
});

test.describe("group off (no GROUP_VIEW_NAME in the test server)", () => {
  test.skip(GROUP_ON, "the group is switched on for this run");

  test("signed in: /group is not a 404 and sends the member to the landing page; no company page links to it", async () => {
    const c = await client(await aal2Cookie(OWNER, KEY));
    const res = await c.get("/group");
    expect(res.status()).not.toBe(404);
    expect(redirectsTo(await res.text(), "/")).toBe(true);
    const home = await (await c.get("/PKG")).text();
    expect(home).not.toContain('href="/group');
    await c.dispose();
  });
});

test.describe("group on (E2E_GROUP_VIEW=1: GROUP_VIEW_NAME and ENABLED_LANES=NC,PKG in the test server)", () => {
  test.skip(!GROUP_ON, "run with E2E_GROUP_VIEW=1");
  test.beforeAll(() => sql("update core.lanes set enabled = true where code = 'NC';"));
  test.afterAll(() => sql("update core.lanes set enabled = false where code = 'NC';"));

  test("a member of two companies: the group is first in the list, /group renders its header, and no separate-plane company appears", async () => {
    const c = await client(await aal2Cookie(OWNER, KEY));
    const home = await (await c.get("/PKG")).text();
    const list = positionOf(home, 'href="/group"');
    expect(list).toBeLessThan(positionOf(home, 'href="/NC"'));
    expect(list).toBeLessThan(positionOf(home, 'href="/PKG"'));
    const group = await c.get("/group");
    expect(group.status()).toBe(200);
    const html = await group.text();
    expect(html).toContain("Sample Group");
    expect(html).toContain('href="/group/contacts"');
    for (const hidden of ["Nichols Law", "/NL", "Ask Pub K", "/APK"]) expect(html, hidden).not.toContain(hidden);
    for (const path of ["/group/contacts", "/group/more", "/group/calendar", "/group/calendar?view=month", "/group/messages", "/group/inbox", "/group/finance", "/group/finance?period=ytd"]) expect((await c.get(path)).status(), path).toBe(200);
    // Only the group's own pages exist under /group: anything else is a real 404 from the proxy.
    for (const path of ["/group/finance/receivables", "/group/inbox/x", "/group/settings", "/group/onboarding", "/group/contacts/x", "/group/calendar/x", "/group/messages/x"]) expect((await c.get(path)).status(), path).toBe(404);
    await c.dispose();
  });

  test("a person with one company is sent to the landing page and sees no group entry", async () => {
    const c = await client(await aal2Cookie("viewer@example.test", KEY));
    const html = await (await c.get("/group")).text();
    expect(redirectsTo(html, "/")).toBe(true);
    const home = await (await c.get("/PKG")).text();
    expect(home).not.toContain('href="/group"');
    expect(home).not.toContain("Sample Group"); // the group's name appears nowhere for a person with one company
    await c.dispose();
  });
});
