// T-311: a signed-in AAL2 browser session for the group specs WITHOUT the UI sign-in: the session cookie from e2e/api-session.ts (emailed code from the local Mailpit, then TOTP, against the
// LOCAL Supabase Auth API) is added to the browser context. One cookie per persona per worker (cached). Synthetic personas on example.test only; local stack only.
import type { BrowserContext, Page } from "@playwright/test";
import { aal2Cookie } from "./api-session";

// This helper reads no environment variable (lint: only spec files may): each spec reads E2E_SUPABASE_PUBLISHABLE_KEY (set by scripts/e2e-reset.mjs from the local stack) and E2E_GROUP_VIEW
// itself and hands the key to `makeSignIn`.
export const OWNER = "owner@example.test"; // owner of every seeded company; member of NC, PKG and the separate-plane NL
export const VIEWER = "viewer@example.test"; // PKG only
export const ADMIN = "admin-technical@example.test"; // PKG (admin_technical) and, from the group fixture, NC as finance_operator (no mail view in NC, no finance view in PKG)

const cache = new Map<string, string>();

/** The Cookie header of a fresh AAL2 session for `email`, kept for the rest of this worker. `key` is the local stack's publishable key. */
async function cookieFor(email: string, key: string): Promise<string> {
  const hit = cache.get(email);
  if (hit) return hit;
  const value = await aal2Cookie(email, key);
  cache.set(email, value);
  return value;
}

/** Returns `signInAs(context, email)`, which puts the session of `email` into the browser context (cookies for 127.0.0.1). */
export function makeSignIn(key: string): (context: BrowserContext, email: string) => Promise<void> {
  return async (context, email) => {
    const header = await cookieFor(email, key);
    await context.clearCookies();
    await context.addCookies(header.split("; ").map((pair) => ({ name: pair.slice(0, pair.indexOf("=")), value: pair.slice(pair.indexOf("=") + 1), domain: "127.0.0.1", path: "/" })));
  };
}

/** Opens /group and waits until every section has left its skeleton (the combined summary card and the merged lists wait for every company). */
export async function openGroup(page: Page): Promise<void> {
  await page.goto("/group");
  await page.getByRole("heading", { level: 1 }).first().waitFor({ state: "attached", timeout: 60_000 });
  await page.getByTestId("group-attention").waitFor({ state: "visible", timeout: 60_000 });
  await page.getByTestId("group-today").waitFor({ state: "visible", timeout: 60_000 });
  await page.waitForFunction(() => document.querySelectorAll("[data-testid=group-home-grid] [class*=animate-pulse]").length === 0, undefined, { timeout: 60_000 });
}
