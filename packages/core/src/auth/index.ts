import "server-only";
// Session → lane guards for route handlers and server actions (T-017). Import path: @nichols/core/auth
//
// - cookieSessionReader(cookies): reads the Supabase session from the request cookies (@supabase/ssr) and VERIFIES
//   the access token (`auth.getClaims`), so the user id and AAL come from a checked JWT, not from cookie contents.
// - requireSession(): a verified session at AAL2 (every user has TOTP, D-6/T-019); { allowAal1: true } only for the
//   sign-in and MFA pages.
// - requireLane(laneId): the session plus the lane client from the lane router (membership, enabled lane, AAL2).
// - requireRole(laneId, roles): requireLane plus core.has_lane_role() for actions a view does not imply.
// - requireStepUp(maxAgeSeconds): AAL2 AND a TOTP verification within the last maxAgeSeconds (T-020), from the
//   verified token's `amr` claim; otherwise AuthError("step_up_required") and the page sends the user to
//   /mfa?reauth=1 for a fresh code. Approvals use it (approvals spec: step_up_max_age_s).
// - authActions(cookies): sign-in by 6-digit email code (primary, D-6) or email link; sign-out (T-018).
// - refreshSession(cookies): for proxy.ts; refreshes the session cookie and reports whether it is signed in.
// Failures throw AuthError (401 without a valid session, 403 otherwise); authErrorResponse() turns one into a Response.
// An auth outage or a configuration error is NOT reported as "no session": it propagates (the route answers 503).
import { z } from "zod";
import { getServerEnv } from "../env/server";
import type { LaneId, LaneSummary } from "../lanes/index";
import { authClient } from "./client";
import { getLaneClient, LANE_ID, listLanes, LaneAccessError, type LaneClient, type LaneRouter, type LaneSession } from "../lane-router/index";

export type Aal = "aal1" | "aal2";
/** `mfaVerifiedAt`: when the user last entered a TOTP code (epoch seconds, from the verified `amr` claim). */
export type VerifiedSession = LaneSession & {
  aal: Aal;
  mfaVerifiedAt: number | null;
  /** T-249: when the verified access token expires (epoch seconds, the `exp` claim). Background work that keeps the token checks it. */
  expiresAt?: number;
  /** T-382: the person's sign-in address, from the verified claims only (never from a request). Absent when the token carries none. */
  email?: string;
};
export type SessionReader = () => Promise<VerifiedSession | null>;
export type Role = "owner" | "finance_operator" | "viewer" | "admin_technical";

/**
 * Request cookies, and (where the framework allows writing) a way to set the refreshed session cookies.
 * apps/web adapts Next's `cookies()` store and the proxy's request/response to this shape.
 */
export type CookieStore = {
  getAll(): { name: string; value: string }[];
  setAll?(
    cookies: { name: string; value: string; options?: Record<string, unknown> }[],
    headers?: Record<string, string>,
  ): void;
};

export class AuthError extends Error {
  readonly status: 401 | 403;
  readonly reason: "no_session" | "mfa_required" | "step_up_required" | "forbidden";
  constructor(reason: AuthError["reason"]) {
    super(
      {
        no_session: "Sign in required.",
        mfa_required: "Two-factor verification required.",
        step_up_required: "Enter a fresh authenticator code.",
        forbidden: "Not allowed.",
      }[reason],
    );
    this.name = "AuthError";
    this.reason = reason;
    this.status = reason === "no_session" ? 401 : 403;
  }
}

/**
 * The session in the cookies, verified once: the access token is checked with `auth.getClaims(token)` (local JWT check
 * when the project signs with an asymmetric key; supabase-js asks the Auth server otherwise) and identity and AAL come
 * from those verified claims only, never from the cookie's user object. "unavailable" is an Auth outage (not "no session").
 */
async function verifiedSession(supabase: ReturnType<typeof authClient>): Promise<VerifiedSession | null | "unavailable"> {
  const { data: sessionData } = await supabase.auth.getSession();
  const token = sessionData.session?.access_token;
  if (!token) return null;
  const { data, error } = await supabase.auth.getClaims(token);
  if (error?.name === "AuthRetryableFetchError") return "unavailable";
  const claims = data?.claims;
  if (error || !claims || typeof claims.sub !== "string" || claims.sub === "") return null;
  return {
    userId: claims.sub,
    accessToken: token,
    aal: claims.aal === "aal2" ? "aal2" : "aal1",
    mfaVerifiedAt: totpVerifiedAt(claims.amr),
    ...(typeof claims.exp === "number" && Number.isFinite(claims.exp) ? { expiresAt: claims.exp } : {}),
    ...(typeof claims.email === "string" && claims.email !== "" && claims.email.length <= 254 ? { email: claims.email } : {}),
  };
}

/**
 * T-249: renews the session (writing the refreshed cookies back) when the access token in the cookies has fewer than
 * `minRemainingS` seconds left, so a server action can hand its lane client to background work (Next's after()) that outlives
 * the usual renewal margin. The cookie expiry only decides WHETHER to renew; callers still check the verified `expiresAt` of
 * the session they then read. Never throws: "failed" for no session, a refused renewal or an Auth outage.
 */
export async function renewSessionIfExpiring(cookies: CookieStore, minRemainingS: number, nowS: number = Math.floor(Date.now() / 1000)): Promise<"fresh" | "renewed" | "failed"> {
  try {
    const supabase = authClient(cookies);
    const { data } = await supabase.auth.getSession();
    if (!data.session) return "failed";
    const exp = data.session.expires_at;
    if (typeof exp === "number" && exp - nowS >= minRemainingS) return "fresh";
    const r = await supabase.auth.refreshSession();
    return !r.error && r.data.session ? "renewed" : "failed";
  } catch {
    return "failed";
  }
}

export function cookieSessionReader(cookies: CookieStore): SessionReader {
  return async () => {
    const session = await verifiedSession(authClient(cookies));
    if (session === "unavailable") throw new Error("auth service unavailable");
    return session;
  };
}

/**
 * The latest TOTP verification time in an `amr` claim (epoch seconds), or null. Only the detailed form (objects with
 * timestamps) counts; the RFC 8176 string form carries no time, so step-up fails closed with it.
 */
export function totpVerifiedAt(amr: unknown): number | null {
  if (!Array.isArray(amr)) return null;
  let latest: number | null = null;
  for (const entry of amr as unknown[]) {
    if (typeof entry !== "object" || entry === null) continue;
    const { method, timestamp } = entry as { method?: unknown; timestamp?: unknown };
    if ((method === "totp" || method === "mfa/totp") && typeof timestamp === "number" && Number.isFinite(timestamp)) {
      latest = latest === null ? timestamp : Math.max(latest, timestamp);
    }
  }
  return latest;
}

/** The step-up windows a caller may ask for (seconds): every existing caller keeps 30 - 3,600; the Teams send (T-288, D-67) has its own 300 - 43,200, the same clamp as `act.approve` and the lane config schema. */
const STEP_UP_BOUNDS = [30, 3600] as const;
const TEAMS_STEP_UP_BOUNDS = [300, 43200] as const;

export type Guards = {
  requireSession(opts?: { allowAal1?: boolean }): Promise<VerifiedSession>;
  requireLane(laneId: LaneId): Promise<{ session: VerifiedSession; laneId: LaneId; client: LaneClient }>;
  /** The session plus the lanes its user may open (the lane switcher's list); AAL2 required. */
  listLanes(): Promise<LaneSummary[]>;
  requireRole(laneId: LaneId, roles: readonly Role[]): Promise<{ session: VerifiedSession; laneId: LaneId; client: LaneClient }>;
  /**
   * AAL2 plus a TOTP code entered within the last `maxAgeSeconds`. Without `opts` the window is 30 - 3,600 (email approvals 30 - 900, QuickBooks, every existing caller): unchanged.
   * `opts.window: "teams"` (T-288, D-67) is the Teams send's own window, 300 - 43,200 (8 hours = 28,800). The bound is chosen by the CALLER'S CODE, never by a request, and the value passed is
   * the lane's `approvals.teams_step_up_max_age_s` read on the server.
   */
  requireStepUp(maxAgeSeconds: number, opts?: { window?: "teams" }): Promise<VerifiedSession>;
};

export function createGuards(
  readSession: SessionReader,
  router: Pick<LaneRouter, "getLaneClient"> & Partial<Pick<LaneRouter, "listLanes">> = { getLaneClient, listLanes },
  now: () => number = Date.now,
): Guards {
  const requireSession: Guards["requireSession"] = async (opts) => {
    // The reader returns null for a missing or invalid session; anything it throws is an outage or misconfiguration.
    const session = await readSession();
    if (!session) throw new AuthError("no_session");
    if (session.aal !== "aal2" && !opts?.allowAal1) throw new AuthError("mfa_required");
    return session;
  };

  const requireLane: Guards["requireLane"] = async (laneId) => {
    const session = await requireSession();
    try {
      const client = await router.getLaneClient(laneId, session);
      return { session, laneId, client };
    } catch (e) {
      if (e instanceof LaneAccessError) throw new AuthError("forbidden");
      throw e;
    }
  };

  const listAllowed: Guards["listLanes"] = async () => {
    const session = await requireSession();
    if (!router.listLanes) throw new Error("lane listing is not configured");
    try {
      return await router.listLanes(session);
    } catch (e) {
      if (e instanceof LaneAccessError) throw new AuthError("forbidden");
      throw e;
    }
  };

  const requireRole: Guards["requireRole"] = async (laneId, roles) => {
    const ctx = await requireLane(laneId);
    if (roles.length === 0) throw new AuthError("forbidden");
    const { data, error } = await ctx.client
      .schema("core")
      .rpc("has_lane_role", { p_uid: ctx.session.userId, p_lane: laneId, p_roles: [...roles] });
    if (error || data !== true) throw new AuthError("forbidden");
    return ctx;
  };

  const requireStepUp: Guards["requireStepUp"] = async (maxAgeSeconds, opts) => {
    const [lo, hi] = opts?.window === "teams" ? TEAMS_STEP_UP_BOUNDS : STEP_UP_BOUNDS;
    if (!Number.isInteger(maxAgeSeconds) || maxAgeSeconds < lo || maxAgeSeconds > hi) throw new AuthError("forbidden");
    const session = await requireSession();
    const nowSeconds = Math.floor(now() / 1000);
    const at = session.mfaVerifiedAt;
    // A timestamp in the future (clock skew beyond 30 s, as in the approvals spec) does not count either.
    if (at === null || nowSeconds - at > maxAgeSeconds || at - nowSeconds > 30) throw new AuthError("step_up_required");
    return session;
  };

  return { requireSession, requireLane, listLanes: listAllowed, requireRole, requireStepUp };
}

// ---------------------------------------------------------------- lane in the URL (T-023)

/**
 * Top-level paths that are not lanes. Every other first path segment is a lane id from the URL. `group` (T-306) is the combined view: a reserved
 * lower-case word, never a lane code (LANE_ID is upper case); its pages run their own check (apps/web/lib/group-page.ts), as lane pages do.
 */
const NON_LANE_SEGMENTS = new Set(["sign-in", "auth", "mfa", "api", "group"]);

/**
 * The lane segment of a page path (`/PKG/finance` → "PKG"), or null when the first segment is not lane-shaped: `/`,
 * the sign-in, MFA and API paths, and root files (`/robots.txt`, `/sitemap.xml`, `/.well-known/x`,
 * `/manifest.webmanifest`). Only the canonical lane code (LANE_ID) is a lane. Any other segment is returned as it is,
 * so requireLane refuses it and the proxy answers 404 (`/pkg`, `/%50KG`, `/PKG;--`, a malformed encoding: fail
 * closed), EXCEPT a segment that contains a dot once decoded, which is a file name and is left to Next. The page's
 * own check is the gate either way.
 */
export function laneSegment(pathname: string): string | null {
  const first = pathname.split("/")[1] ?? "";
  if (first === "" || NON_LANE_SEGMENTS.has(first)) return null;
  if (LANE_ID.test(first)) return first;
  let decoded: string;
  try {
    decoded = decodeURIComponent(first);
  } catch {
    return first;
  }
  return decoded.includes(".") ? null : first;
}

/**
 * "denied" when the signed-in user definitely may not open this lane (not a member, lane disabled or unknown, or an
 * invalid id); "unknown" for anything else (no session, AAL1, outage), which the page itself then answers. Used by
 * the proxy ONLY to answer with a real 404 status before streaming starts; pages call requireLane regardless.
 */
export async function laneVerdict(guards: Pick<Guards, "requireLane">, segment: string): Promise<"allowed" | "denied" | "unknown"> {
  try {
    await guards.requireLane(segment);
    return "allowed";
  } catch (e) {
    return e instanceof AuthError && e.reason === "forbidden" ? "denied" : "unknown";
  }
}

// ---------------------------------------------------------------- sign-in and sign-out (T-018)

const emailSchema = z.email().max(254);
const codeSchema = z.string().regex(/^\d{6}$/);
const tokenHashSchema = z.string().min(8).max(512).regex(/^[A-Za-z0-9_-]+$/);

export type AuthActions = {
  /**
   * Emails a 6-digit code (and a link) to an EXISTING user; never creates users (invite-only). Resolves the same way
   * whether or not the address belongs to a user, so the form cannot be used to discover accounts. Throws
   * AuthError("forbidden") only for a malformed address.
   */
  sendSignInCode(email: string): Promise<void>;
  /** Verifies the 6-digit code; on success the session cookie is set. False for a wrong or expired code. */
  verifySignInCode(email: string, code: string): Promise<boolean>;
  /** Verifies an email link's token hash (secondary flow; opens in the browser). */
  verifyEmailLink(tokenHash: string): Promise<boolean>;
  /** Ends this device's session (other devices keep theirs). */
  signOut(): Promise<void>;
};

export function authActions(cookies: CookieStore): AuthActions {
  return {
    async sendSignInCode(email) {
      const parsed = emailSchema.safeParse(email.trim().toLowerCase());
      if (!parsed.success) throw new AuthError("forbidden");
      const appUrl = getServerEnv().NEXT_PUBLIC_APP_URL;
      const { error } = await authClient(cookies).auth.signInWithOtp({
        email: parsed.data,
        options: { shouldCreateUser: false, emailRedirectTo: `${appUrl}/auth/confirm` },
      });
      // Unknown address and rate limits look like success; an outage is an error (the page shows "try again").
      if (error?.name === "AuthRetryableFetchError") throw new Error("auth service unavailable");
    },
    async verifySignInCode(email, code) {
      const e = emailSchema.safeParse(email.trim().toLowerCase());
      const c = codeSchema.safeParse(code.trim());
      if (!e.success || !c.success) return false;
      const { data, error } = await authClient(cookies).auth.verifyOtp({ email: e.data, token: c.data, type: "email" });
      if (error?.name === "AuthRetryableFetchError") throw new Error("auth service unavailable");
      return !error && !!data.session;
    },
    async verifyEmailLink(tokenHash) {
      const t = tokenHashSchema.safeParse(tokenHash);
      if (!t.success) return false;
      const { data, error } = await authClient(cookies).auth.verifyOtp({ token_hash: t.data, type: "email" });
      if (error?.name === "AuthRetryableFetchError") throw new Error("auth service unavailable");
      return !error && !!data.session;
    },
    async signOut() {
      await authClient(cookies).auth.signOut({ scope: "local" });
    },
  };
}

/**
 * For proxy.ts: refreshes the session cookie when needed (writes go through cookies.setAll) and reports whether
 * the request carries a valid session and at which AAL. Never throws for a missing or invalid session, nor for an
 * Auth outage: that reads as signed out here, so the proxy redirects to /sign-in as it always did (the page itself still
 * treats an outage as an error, never as access). `session` is the same verified session, so the
 * proxy's lane check does not read and verify the cookie a second time.
 */
export async function refreshSession(cookies: CookieStore): Promise<{ signedIn: boolean; aal: Aal | null; session: VerifiedSession | null }> {
  const session = await verifiedSession(authClient(cookies));
  if (session === null || session === "unavailable") return { signedIn: false, aal: null, session: null };
  return { signedIn: true, aal: session.aal, session };
}

/**
 * A safe post-sign-in destination: a same-origin path only, returned in normalised form (dot segments resolved), so
 * nothing downstream can turn it into `//host` (T-018 review L1). "/" for anything else, including schemes, `//host`,
 * backslashes, whitespace and control characters.
 */
export function safeNextPath(next: unknown): string {
  if (typeof next !== "string" || next.length > 512 || !next.startsWith("/") || next.startsWith("//")) return "/";
  if (/[\\\s\u0000-\u001f\u007f-\u009f]/.test(next)) return "/";
  let url: URL;
  try {
    url = new URL(next, "http://next.invalid");
  } catch {
    return "/";
  }
  if (url.origin !== "http://next.invalid" || url.pathname.startsWith("//")) return "/";
  return `${url.pathname}${url.search}${url.hash}`;
}

export { mfaActions, type MfaActions, type MfaStatus, type TotpEnrollment, type TotpResult } from "./mfa";

/** A JSON error Response for an AuthError (no detail beyond the reason); null for any other error. */
export function authErrorResponse(e: unknown): Response | null {
  if (!(e instanceof AuthError)) return null;
  return Response.json({ error: e.reason }, { status: e.status, headers: { "cache-control": "no-store" } });
}
