// Pure Zod schemas and validation helpers for environment variables. No `server-only`, no process.env access,
// no side effects: every function takes an env record, so tests and CI inject their own.
// Variable names must match `.env.example` exactly.
//
// Error policy: nothing in this file ever puts an environment VALUE into an error or log line. Errors carry
// variable NAMES only.
import { z } from "zod";
import { isSecretLikeValue } from "./secret-patterns";

export type EnvRecord = Readonly<Record<string, string | undefined>>;

// ---------------------------------------------------------------- shared validators

const httpUrl = () => z.url({ protocol: /^https?$/ });

/** A value that is shipped to the browser must not look like a secret and must not carry stray whitespace. */
const publicValue = <S extends z.ZodType<string, string>>(schema: S) =>
  z
    .string()
    .refine((v) => v === v.trim(), { message: "surrounding whitespace" })
    .refine((v) => !isSecretLikeValue(v), { message: "value looks like a secret and cannot be public" })
    .pipe(schema); // checks run on the raw value first: z.url() would normalise whitespace away

const supabaseUrl = publicValue(httpUrl());
const supabasePublishableKey = publicValue(z.string().regex(/^sb_publishable_[A-Za-z0-9_-]+$/));
const supabaseSecretKey = z.string().min(1); // sb_secret_...: jobs + token vault only (see getSupabaseSecretKey)
const vapidPublicKey = publicValue(z.string().regex(/^[A-Za-z0-9_-]{86,88}$/)); // uncompressed P-256 point, base64url
const sentryDsn = publicValue(httpUrl());

// ---------------------------------------------------------------- client (browser-visible) schema

// The Supabase pair is optional in the schema because a PR Preview (APP_ENV=preview) may have no database. The
// server schema and the build gate require it everywhere else; the browser cannot see APP_ENV, so it only checks
// that the pair is complete. Use requireSupabasePublicEnv() where a database is needed.
export const clientEnvShape = {
  NEXT_PUBLIC_APP_URL: publicValue(httpUrl()),
  NEXT_PUBLIC_SUPABASE_URL: supabaseUrl.optional(),
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: supabasePublishableKey.optional(),
  NEXT_PUBLIC_VAPID_PUBLIC_KEY: vapidPublicKey.optional(),
  NEXT_PUBLIC_SENTRY_DSN: sentryDsn.optional(),
};

const SUPABASE_PUBLIC_NAMES = ["NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY"] as const;
const SUPABASE_NAMES = [...SUPABASE_PUBLIC_NAMES, "SUPABASE_SECRET_KEY"] as const;

/** Reports every name in `names` that is absent, when some but not all of them are present. */
function requireAllOrNone(v: Record<string, unknown>, names: readonly string[], ctx: z.RefinementCtx): void {
  const present = names.filter((n) => v[n] !== undefined);
  if (present.length === 0 || present.length === names.length) return;
  for (const n of names) if (v[n] === undefined) ctx.addIssue({ code: "custom", message: "required", path: [n] });
}

export const clientEnvSchema = z
  .object(clientEnvShape)
  .superRefine((v, ctx) => requireAllOrNone(v, SUPABASE_PUBLIC_NAMES, ctx));
export type ClientEnv = z.infer<typeof clientEnvSchema>;
export const CLIENT_ENV_NAMES = Object.keys(clientEnvShape) as (keyof typeof clientEnvShape)[];

// ---------------------------------------------------------------- production detection

/** Production (fail-closed) when APP_ENV=production or Vercel says VERCEL_ENV=production. */
export function isProduction(env: EnvRecord): boolean {
  // Trimmed like every other value (normalizeEnv), so "production\t" can never read as "not production".
  return env.APP_ENV?.trim() === "production" || env.VERCEL_ENV?.trim() === "production";
}

/**
 * Environments allowed to hold real company data and production vendor keys: the Vercel Staging environment
 * and Production (decided Oct 28, 2026). PR Previews (APP_ENV=preview) and local dev are not.
 */
export function isRealDataEnv(env: EnvRecord): boolean {
  if (isProduction(env)) return true;
  // On Vercel, staging is only the custom environment "staging"; a PR Preview or `vercel dev` never is, whatever
  // APP_ENV claims. Off Vercel, APP_ENV=staging is a developer machine pointed at staging (allowed by design).
  return env.APP_ENV?.trim() === "staging" && (!isVercel(env.VERCEL) || env.VERCEL_TARGET_ENV?.trim() === "staging");
}

// ---------------------------------------------------------------- server schema

const laneIdList = z
  .string()
  .transform((v) => [
    ...new Set(
      v
        .split(",")
        .map((s) => s.trim())
        .filter((s) => s.length > 0),
    ),
  ])
  .pipe(z.array(z.string().regex(/^[A-Z][A-Z0-9_]*$/, "lane ids are upper-case")).min(1));

// ---------------------------------------------------------------- group view setting (T-306, docs/specs/group-view.md 6.2)

/** The two optional variables of the "group" view. They are NOT part of the server schema above, on purpose: an invalid value must switch the option off, never stop the app for the companies (spec 15 item 9). */
export const GROUP_VIEW_ENV_NAMES = ["GROUP_VIEW_NAME", "GROUP_VIEW_LANES"] as const;
// Trimmed (normalizeEnv), NFKC-normalised (so a fullwidth letter or digit folds to its ASCII form and is then checked as that), runs of spaces collapsed to one and trimmed AGAIN (a leading U+3000 or NBSP becomes a space only after NFKC), 1 - 40 characters:
// ASCII letters and the accented letters of Latin-1 Supplement and Latin Extended-A only (so small capitals, U+01C0, Latin alpha, the dotless i and modifier letters are refused), ASCII digits,
// spaces and & . , ' - only, with at least one letter. No control, bidi, format, combining, other-script or other-numeral character and no punctuation-only name can match.
const LATIN_LETTER = String.raw`[A-Za-z\u00C0-\u00D6\u00D8-\u00F6\u00F8-\u00FF\u0100-\u0130\u0132-\u017F]`;
const GROUP_VIEW_NAME_RULE = new RegExp(String.raw`^(?:${LATIN_LETTER}|[0-9 &.,'-]){1,40}$`, "u");
const GROUP_VIEW_NAME_HAS_LETTER = new RegExp(LATIN_LETTER, "u");
const GROUP_VIEW_LANE_RULE = /^[A-Z][A-Z0-9_]*$/;

export type GroupViewSetting = {
  /** The group's display name, or null: the option is off (unset or invalid). */
  name: string | null;
  /** The configured company codes (the ENABLED_LANES format), or null (unset: every group-eligible company the person can open). */
  lanes: string[] | null;
  /** Names (never values) of the variables that were set but not valid and so were ignored. */
  invalid: string[];
};

/**
 * Reads the group view setting from `env`. Never throws and never returns a malformed value. Fail closed: a malformed name, or a malformed company list
 * (a list can only narrow, so a bad one must not silently mean "everything"), gives `name: null` (option off). A blank value counts as unset.
 */
export function parseGroupViewSetting(env: EnvRecord): GroupViewSetting {
  const clean = normalizeEnv(env);
  const invalid: string[] = [];
  let name: string | null = null;
  const rawName = clean.GROUP_VIEW_NAME?.normalize("NFKC").replace(/ {2,}/g, " ").trim();
  if (rawName !== undefined) {
    if (GROUP_VIEW_NAME_RULE.test(rawName) && GROUP_VIEW_NAME_HAS_LETTER.test(rawName)) name = rawName;
    else invalid.push("GROUP_VIEW_NAME");
  }
  let lanes: string[] | null = null;
  const rawLanes = clean.GROUP_VIEW_LANES;
  if (rawLanes !== undefined) {
    const list = [...new Set(rawLanes.split(",").map((x) => x.trim()).filter((x) => x.length > 0))];
    if (list.length > 0 && list.every((x) => GROUP_VIEW_LANE_RULE.test(x))) lanes = list;
    else invalid.push("GROUP_VIEW_LANES");
  }
  if (invalid.includes("GROUP_VIEW_LANES")) name = null;
  return { name, lanes, invalid };
}

/** Required in every environment; on a PR Preview (APP_ENV=preview) the Supabase variables are all or none. */
export const serverCoreShape = {
  APP_ENV: z.enum(["local", "preview", "staging", "production"]),
  ENABLED_LANES: laneIdList,
  SUPABASE_SECRET_KEY: supabaseSecretKey,
  SUPABASE_NL_URL: httpUrl().optional(), // reserved for the later Nichols Law rollout
  SUPABASE_NL_SECRET_KEY: z.string().min(1).optional(),
};

/**
 * Optional everywhere (the feature reports "not configured" when the group is absent). In production a partially set
 * group is an error, so a half-entered key fails the build instead of silently switching the feature off.
 */
// A model id after trimming (normalize() trims every value centrally). An internal space, a tab or any other
// character outside the pattern is rejected; the rule text names the variable's problem, never its value.
const MODEL_ID = /^claude-[a-z0-9-]+$/;
const modelId = z.string().refine((v) => MODEL_ID.test(v), { message: "invalid model id" }); // refine = a "custom" issue, so the rule text is reported
export const anthropicShape = {
  ANTHROPIC_API_KEY: z.string().min(1),
  ANTHROPIC_MODEL_ANALYSIS: modelId,
  ANTHROPIC_MODEL_FAST: modelId,
};
export const inngestShape = {
  INNGEST_EVENT_KEY: z.string().min(1),
  INNGEST_SIGNING_KEY: z.string().min(1),
};
export const anthropicEnvSchema = z.object(anthropicShape);
export const inngestEnvSchema = z.object(inngestShape);

const isVercel = (v: string | undefined) => v !== undefined && /^(1|true)$/i.test(v.trim());

type CrossFieldInput = {
  APP_ENV?: string;
  VERCEL?: string;
  VERCEL_ENV?: string;
  VERCEL_TARGET_ENV?: string;
  INTUIT_ENVIRONMENT?: string;
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY?: unknown;
  SUPABASE_SECRET_KEY?: unknown;
  NEXT_PUBLIC_APP_URL?: unknown;
  NEXT_PUBLIC_SUPABASE_URL?: unknown;
  NEXT_PUBLIC_SENTRY_DSN?: unknown;
  SUPABASE_NL_URL?: unknown;
  SUPABASE_NL_SECRET_KEY?: unknown;
  INNGEST_EVENT_KEY?: unknown;
  INNGEST_SIGNING_KEY?: unknown;
};
const HTTPS_OUTSIDE_LOCAL = ["NEXT_PUBLIC_APP_URL", "NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_NL_URL", "NEXT_PUBLIC_SENTRY_DSN"] as const;

/** Cross-field rules. Issues name variables only. */
function crossFieldRules(v: CrossFieldInput, ctx: z.RefinementCtx): void {
  const issue = (name: string) => ctx.addIssue({ code: "custom", message: "invalid combination", path: [name] });
  // APP_ENV must agree with the platform. (A missing APP_ENV is already reported as missing.)
  // On Vercel, the custom environment "staging" reports VERCEL_ENV=preview with VERCEL_TARGET_ENV=staging; a PR
  // Preview reports VERCEL_TARGET_ENV=preview. Only the former may call itself staging.
  if (isVercel(v.VERCEL) && v.VERCEL_ENV === undefined) issue("VERCEL_ENV"); // Vercel always sets it: fail closed
  if (v.APP_ENV !== undefined) {
    // `vercel dev` (VERCEL_ENV=development) is local; any other Vercel deployment is not.
    if (isVercel(v.VERCEL) && (v.APP_ENV === "local") !== (v.VERCEL_ENV === "development")) issue("APP_ENV");
    else if (isVercel(v.VERCEL) && v.APP_ENV === "staging" && v.VERCEL_TARGET_ENV !== "staging") issue("APP_ENV");
    else if (v.VERCEL_ENV === "production" && v.APP_ENV !== "production") issue("APP_ENV");
    else if (v.VERCEL_ENV === "preview" && v.APP_ENV !== (v.VERCEL_TARGET_ENV === "staging" ? "staging" : "preview"))
      issue("APP_ENV");
    else if (v.APP_ENV === "preview" && v.VERCEL_ENV !== "preview") issue("APP_ENV");
  }
  // Supabase on a PR Preview: all or none (a synthetic-data project, H-025). Required by the shape everywhere else.
  if (v.APP_ENV === "preview") {
    requireAllOrNone(v, SUPABASE_NAMES, ctx);
    // The Nichols Law data plane is real data: never on a PR Preview.
    for (const name of ["SUPABASE_NL_URL", "SUPABASE_NL_SECRET_KEY"] as const) if (v[name] !== undefined) issue(name);
    // Job keys sign and send real events: never in unreviewed PR code (T-037 review M2).
    for (const name of ["INNGEST_EVENT_KEY", "INNGEST_SIGNING_KEY"] as const) if (v[name] !== undefined) issue(name);
  }
  // Production Intuit keys only where real data may live (Staging, Production).
  if (
    v.INTUIT_ENVIRONMENT === "production" &&
    !isRealDataEnv({ APP_ENV: v.APP_ENV, VERCEL: v.VERCEL, VERCEL_ENV: v.VERCEL_ENV, VERCEL_TARGET_ENV: v.VERCEL_TARGET_ENV })
  )
    issue("INTUIT_ENVIRONMENT");
  // Outside local (or in production) every configured URL must be https.
  const strict = isProduction({ APP_ENV: v.APP_ENV, VERCEL_ENV: v.VERCEL_ENV }) || (v.APP_ENV !== undefined && v.APP_ENV !== "local");
  if (!strict) return;
  for (const name of HTTPS_OUTSIDE_LOCAL) {
    const value = v[name];
    if (typeof value === "string" && !value.startsWith("https://")) issue(name);
  }
}

// Platform variables and INTUIT_ENVIRONMENT, read only by the cross-field rules (INTUIT_ENVIRONMENT is checked at
// build and boot as well as when the connector is used).
const platformShape = {
  VERCEL: z.string().optional(),
  VERCEL_ENV: z.string().optional(),
  VERCEL_TARGET_ENV: z.string().optional(),
  INTUIT_ENVIRONMENT: z.enum(["sandbox", "production"]).optional(),
  // Declared so the cross-field rules see them in every environment (a PR Preview refuses them, T-037 review M2);
  // their real validation is the Inngest group (all-or-none in production).
  INNGEST_EVENT_KEY: z.string().optional(),
  INNGEST_SIGNING_KEY: z.string().optional(),
};
const supabaseRequiredShape = {
  NEXT_PUBLIC_SUPABASE_URL: supabaseUrl,
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: supabasePublishableKey,
};
const baseShape = { ...clientEnvShape, ...serverCoreShape, ...platformShape, ...supabaseRequiredShape };
export const serverEnvSchema = z.object(baseShape).superRefine(crossFieldRules);
const optionalShape = <S extends Record<string, z.ZodString>>(shape: S) =>
  Object.fromEntries(Object.entries(shape).map(([k, s]) => [k, s.optional()])) as { [K in keyof S]: z.ZodOptional<S[K]> };
export const serverEnvProductionSchema = z
  .object({ ...baseShape, ...optionalShape(anthropicShape), ...optionalShape(inngestShape) })
  .superRefine((v, ctx) => {
    crossFieldRules(v, ctx);
    requireAllOrNone(v, Object.keys(anthropicShape), ctx);
    requireAllOrNone(v, Object.keys(inngestShape), ctx);
  });
/** PR Preview (APP_ENV=preview): the database is optional. Chosen only when APP_ENV says so (parseServerEnv). */
export const serverEnvPreviewSchema = z
  .object({ ...baseShape, ...clientEnvShape, SUPABASE_SECRET_KEY: supabaseSecretKey.optional() })
  .superRefine(crossFieldRules);

// Deliberately the loosest type (from the preview schema): one getServerEnv serves every environment, so Supabase
// values may be absent; code that needs a database goes through getSupabaseSecretKey / requireSupabasePublicEnv.
export type ServerEnvWithSecrets = z.infer<typeof serverEnvPreviewSchema>;
/** The general server env object: no secret keys (use getSupabaseSecretKey / getAnthropicEnv). */
export type ServerEnv = Omit<ServerEnvWithSecrets, "SUPABASE_SECRET_KEY" | "SUPABASE_NL_SECRET_KEY">;
export const SERVER_ONLY_ENV_NAMES = [
  ...Object.keys(serverCoreShape),
  ...GROUP_VIEW_ENV_NAMES,
  ...Object.keys(anthropicShape),
  ...Object.keys(inngestShape),
];

// ---------------------------------------------------------------- connector credentials (optional at startup)

const nonEmpty = z.string().min(1);
const intuitEnvironment = z.enum(["sandbox", "production"]);

export const connectorEnvShapes = {
  google: {
    GOOGLE_OAUTH_CLIENT_ID: nonEmpty,
    GOOGLE_OAUTH_CLIENT_SECRET: nonEmpty,
    // The redirect URI registered with Google (ends with /api/connect/google/callback). Optional only in local dev, where it
    // defaults to http://localhost:3000/api/connect/google/callback; required (https) everywhere else.
    GOOGLE_REDIRECT_URI: httpUrl().optional(),
    GOOGLE_CLOUD_PROJECT_ID: nonEmpty.optional(),
    GMAIL_PUBSUB_TOPIC: nonEmpty.optional(),
  },
  // Microsoft Graph (T-251, spec microsoft.md 5.2): one multi-tenant app per cloud, so there is no tenant id here (allowed
  // tenants live in lane_config, the actual tenant on the connection). The redirect URI follows the GOOGLE_REDIRECT_URI rules.
  graph: {
    GRAPH_CLIENT_ID: nonEmpty,
    GRAPH_CLIENT_SECRET: nonEmpty,
    GRAPH_REDIRECT_URI: httpUrl().optional(),
    // T-068: the public https URL Microsoft calls with change notifications (ends with /api/webhooks/microsoft). Optional everywhere: unset
    // means no subscription is created and polling stays the only way mail and calendar are fetched (the normal local and preview state).
    // Any string passes here on purpose; `graphNotificationUrl` checks it, so a typo cannot stop Microsoft connect, sync or health.
    GRAPH_NOTIFICATION_URL: nonEmpty.max(2048).optional(),
  },
  // Microsoft Teams (T-279, docs/specs/messages.md 5; decision D-66): a SECOND Entra app registration used only for Teams chats, so the mail app above is never
  // touched and a Teams token cannot reach mail. Same multi-tenant shape and the same redirect rules as `graph`; its callback ends with /api/connect/teams/callback.
  graph_teams: {
    GRAPH_TEAMS_CLIENT_ID: nonEmpty,
    GRAPH_TEAMS_CLIENT_SECRET: nonEmpty,
    GRAPH_TEAMS_REDIRECT_URI: httpUrl().optional(),
  },
  // A separate app registered inside the GCC High cloud. Defined only; nothing reads it until T-267.
  graph_usgov: {
    GRAPH_USGOV_CLIENT_ID: nonEmpty,
    GRAPH_USGOV_CLIENT_SECRET: nonEmpty,
    GRAPH_USGOV_REDIRECT_URI: httpUrl().optional(),
  },
  intuit: {
    INTUIT_CLIENT_ID: nonEmpty,
    INTUIT_CLIENT_SECRET: nonEmpty,
    INTUIT_ENVIRONMENT: intuitEnvironment.optional(),
    INTUIT_REDIRECT_URI: httpUrl(),
    // Added when the webhook endpoint exists (H-024). Optional here so connecting needs only the four OAuth variables;
    // the webhook receiver (T-053) fails closed when it is unset.
    INTUIT_WEBHOOK_VERIFIER_TOKEN: nonEmpty.optional(),
  },
  // The webhook receiver's own shape (T-053, T-050 security L5): it needs only the verifier token, and it is REQUIRED here, so
  // an unset or empty token makes the receiver answer 503 (fail closed) instead of verifying against nothing.
  intuit_webhook: {
    INTUIT_WEBHOOK_VERIFIER_TOKEN: nonEmpty,
  },
  stripe: {
    STRIPE_RESTRICTED_KEY: nonEmpty,
    STRIPE_WEBHOOK_SECRET: nonEmpty,
  },
  ghl: {
    GHL_PRIVATE_INTEGRATION_TOKEN: nonEmpty,
    GHL_LOCATION_ID: nonEmpty,
  },
  // Composio (T-219, D-30): the project API key is the only Composio secret. The two auth config ids are Composio project
  // settings (not secrets); each is optional, and a toolkit without its id shows "Not configured" on Settings.
  composio: {
    COMPOSIO_API_KEY: nonEmpty,
    COMPOSIO_GMAIL_AUTH_CONFIG_ID: nonEmpty.optional(),
    COMPOSIO_GOOGLECALENDAR_AUTH_CONFIG_ID: nonEmpty.optional(),
  },
  monday: { MONDAY_API_TOKEN: nonEmpty },
  notion: { NOTION_INTEGRATION_TOKEN: nonEmpty },
  push: {
    VAPID_PRIVATE_KEY: nonEmpty,
    VAPID_SUBJECT: nonEmpty.regex(/^(mailto:|https:\/\/)/, "must start with mailto: or https://"),
    NEXT_PUBLIC_VAPID_PUBLIC_KEY: vapidPublicKey,
  },
  sentry: { NEXT_PUBLIC_SENTRY_DSN: sentryDsn },
} as const;

/** Runtime facts that connector rules need, derived from the REAL process env by server code. */
export type RuntimeFlags = { production: boolean; local: boolean; realData: boolean; /** Origin of NEXT_PUBLIC_APP_URL, when set and valid. */ appOrigin?: string | undefined };
export const runtimeFlags = (env: EnvRecord): RuntimeFlags => ({
  production: isProduction(env),
  local: env.APP_ENV?.trim() === "local",
  realData: isRealDataEnv(env),
  appOrigin: typeof env.NEXT_PUBLIC_APP_URL === "string" && URL.canParse(env.NEXT_PUBLIC_APP_URL.trim()) ? new URL(env.NEXT_PUBLIC_APP_URL.trim()).origin : undefined,
});

const MICROSOFT_LOCAL_REDIRECT = "http://localhost:3000/api/connect/microsoft/callback";
const TEAMS_LOCAL_REDIRECT = "http://localhost:3000/api/connect/teams/callback";

/** Redirect rules shared by the Microsoft groups (same as GOOGLE_REDIRECT_URI): optional locally; elsewhere required, https, own origin. */
function checkRedirect(value: string | undefined, name: string, flags: RuntimeFlags, ctx: z.RefinementCtx): void {
  if (flags.local) return;
  if (value === undefined) ctx.addIssue({ code: "custom", message: "required outside local development", path: [name] });
  else if (!value.startsWith("https://")) ctx.addIssue({ code: "custom", message: "https required", path: [name] });
  else if (new URL(value).origin !== flags.appOrigin) ctx.addIssue({ code: "custom", message: "must be on the app's own origin", path: [name] });
}

/** The path Microsoft's change notifications are sent to (T-068); the receiver route is `app/api/webhooks/microsoft`. */
export const MICROSOFT_NOTIFICATION_PATH = "/api/webhooks/microsoft";

/**
 * GRAPH_NOTIFICATION_URL rules (T-068): optional; when set it must be https (Microsoft cannot call anything else, in local development too), have no credentials, query or
 * fragment, end exactly with the receiver path, and outside local sit on the app's own origin. The value is the only source of the notification URL: it is never taken from a request
 * header or host. Returns the fixed rule text it breaks, or null. It is NOT part of the `graph` schema on purpose: a mistake in this one optional variable must not stop Microsoft
 * connect, sync or health (those read the same group); it only stops subscriptions (see `graphNotificationUrl`).
 */
export function notificationUrlProblem(value: string, flags: RuntimeFlags): string | null {
  const url = URL.canParse(value) ? new URL(value) : null;
  if (!url || url.protocol !== "https:") return "https required";
  // One fixed rule text (the error text never carries a value): no credentials, query or fragment, and exactly the receiver path.
  if (url.username !== "" || url.password !== "" || url.search !== "" || url.hash !== "" || url.pathname !== MICROSOFT_NOTIFICATION_PATH) return "must be the receiver URL";
  if (!flags.local && url.origin !== flags.appOrigin) return "must be on the app's own origin";
  return null;
}

/** The checked notification URL of a parsed `graph` group: null when unset; an EnvValidationError (name and fixed rule only) when set and wrong. */
export function graphNotificationUrl(group: { GRAPH_NOTIFICATION_URL?: string | undefined }, flags: RuntimeFlags): string | null {
  const value = group.GRAPH_NOTIFICATION_URL;
  if (value === undefined) return null;
  const rule = notificationUrlProblem(value, flags);
  if (rule !== null) throw new EnvValidationError("graph", [], ["GRAPH_NOTIFICATION_URL"], { GRAPH_NOTIFICATION_URL: rule });
  return value;
}

/** One schema factory per connector. The returned values contain only the connector's own variables. */
export const connectorSchemaFactories = {
  google: (flags: RuntimeFlags) =>
    z
      .object(connectorEnvShapes.google)
      .superRefine((v, ctx) => {
        if (!flags.local && v.GOOGLE_REDIRECT_URI === undefined)
          ctx.addIssue({ code: "custom", message: "required outside local development", path: ["GOOGLE_REDIRECT_URI"] });
        else if (!flags.local && v.GOOGLE_REDIRECT_URI !== undefined && !v.GOOGLE_REDIRECT_URI.startsWith("https://"))
          ctx.addIssue({ code: "custom", message: "https required", path: ["GOOGLE_REDIRECT_URI"] });
        // Outside local the redirect must land on this app: the app's own origin (NEXT_PUBLIC_APP_URL), or fail closed.
        else if (!flags.local && v.GOOGLE_REDIRECT_URI !== undefined && new URL(v.GOOGLE_REDIRECT_URI).origin !== flags.appOrigin)
          ctx.addIssue({ code: "custom", message: "must be on the app's own origin", path: ["GOOGLE_REDIRECT_URI"] });
      })
      .transform((v) => ({ ...v, GOOGLE_REDIRECT_URI: v.GOOGLE_REDIRECT_URI ?? "http://localhost:3000/api/connect/google/callback" })),
  graph: (flags: RuntimeFlags) =>
    z
      .object(connectorEnvShapes.graph)
      .superRefine((v, ctx) => checkRedirect(v.GRAPH_REDIRECT_URI, "GRAPH_REDIRECT_URI", flags, ctx))
      .transform((v) => ({ ...v, GRAPH_REDIRECT_URI: v.GRAPH_REDIRECT_URI ?? MICROSOFT_LOCAL_REDIRECT })),
  graph_teams: (flags: RuntimeFlags) =>
    z
      .object(connectorEnvShapes.graph_teams)
      .superRefine((v, ctx) => checkRedirect(v.GRAPH_TEAMS_REDIRECT_URI, "GRAPH_TEAMS_REDIRECT_URI", flags, ctx))
      .transform((v) => ({ ...v, GRAPH_TEAMS_REDIRECT_URI: v.GRAPH_TEAMS_REDIRECT_URI ?? TEAMS_LOCAL_REDIRECT })),
  graph_usgov: (flags: RuntimeFlags) =>
    z
      .object(connectorEnvShapes.graph_usgov)
      .superRefine((v, ctx) => checkRedirect(v.GRAPH_USGOV_REDIRECT_URI, "GRAPH_USGOV_REDIRECT_URI", flags, ctx))
      .transform((v) => ({ ...v, GRAPH_USGOV_REDIRECT_URI: v.GRAPH_USGOV_REDIRECT_URI ?? MICROSOFT_LOCAL_REDIRECT })),
  intuit: (flags: RuntimeFlags) =>
    z
      .object(connectorEnvShapes.intuit)
      .superRefine((v, ctx) => {
        if (!flags.local && !v.INTUIT_REDIRECT_URI.startsWith("https://"))
          ctx.addIssue({ code: "custom", message: "https required", path: ["INTUIT_REDIRECT_URI"] });
        if (flags.production && v.INTUIT_ENVIRONMENT === undefined)
          ctx.addIssue({ code: "custom", message: "must be explicit in production", path: ["INTUIT_ENVIRONMENT"] });
        if (!flags.realData && v.INTUIT_ENVIRONMENT === "production")
          ctx.addIssue({ code: "custom", message: "only in staging or production", path: ["INTUIT_ENVIRONMENT"] });
      })
      .transform((v) => ({ ...v, INTUIT_ENVIRONMENT: v.INTUIT_ENVIRONMENT ?? ("sandbox" as const) })),
  intuit_webhook: () => z.object(connectorEnvShapes.intuit_webhook),
  stripe: () => z.object(connectorEnvShapes.stripe),
  ghl: () => z.object(connectorEnvShapes.ghl),
  composio: () => z.object(connectorEnvShapes.composio),
  monday: () => z.object(connectorEnvShapes.monday),
  notion: () => z.object(connectorEnvShapes.notion),
  push: () => z.object(connectorEnvShapes.push),
  sentry: () => z.object(connectorEnvShapes.sentry),
} as const;

export type ConnectorName = keyof typeof connectorSchemaFactories;
export type ConnectorEnv<C extends ConnectorName> = z.infer<ReturnType<(typeof connectorSchemaFactories)[C]>>;
export const CONNECTOR_NAMES = Object.keys(connectorSchemaFactories) as ConnectorName[];

// ---------------------------------------------------------------- validation (names only, never values)

/**
 * The rule texts the schema's own checks use (written in this file, never built from a value). Only these reach an
 * EnvValidationError's `rules`; any other issue is reported as the generic rule. A test keeps this list in step with the
 * `message:` literals in this file.
 */
export const ENV_RULE_TEXTS: ReadonlySet<string> = new Set([
  "surrounding whitespace",
  "invalid model id",
  "value looks like a secret and cannot be public",
  "required",
  "invalid combination",
  "required outside local development",
  "https required",
  "must be on the app's own origin",
  "must be the receiver URL",
  "must be explicit in production",
  "only in staging or production",
]);
export const GENERIC_ENV_RULE = "is missing or not valid";

export class EnvValidationError extends Error {
  readonly scope: string;
  readonly missing: readonly string[];
  readonly invalid: readonly string[];
  /** Variable name -> the rule it broke (fixed text from ENV_RULE_TEXTS; never a value). */
  readonly rules: Readonly<Record<string, string>>;

  constructor(scope: string, missing: readonly string[], invalid: readonly string[], rules: Readonly<Record<string, string>> = {}) {
    const parts: string[] = [];
    if (missing.length > 0) parts.push(`missing: ${missing.join(", ")}`);
    if (invalid.length > 0) parts.push(`invalid: ${invalid.join(", ")}`);
    super(`Environment validation failed for ${scope} (${parts.join("; ")}). Values are never printed.`);
    this.name = "EnvValidationError";
    this.scope = scope;
    this.missing = missing;
    this.invalid = invalid;
    this.rules = rules;
  }
}

const VARIABLE_NAME = /^[A-Z][A-Z0-9_]{0,63}$/;

/**
 * Names and rules for a log line, e.g. "GOOGLE_REDIRECT_URI: must be on the app's own origin; X: is not set".
 * Names must look like variable names and rules come from the fixed list, so no value can be carried through here.
 */
export function describeEnvError(e: EnvValidationError): string {
  const parts: string[] = [];
  for (const n of e.missing) if (VARIABLE_NAME.test(n)) parts.push(`${n}: is not set`);
  for (const n of e.invalid) {
    if (!VARIABLE_NAME.test(n)) continue;
    const rule = e.rules[n];
    parts.push(`${n}: ${rule !== undefined && ENV_RULE_TEXTS.has(rule) ? rule : GENERIC_ENV_RULE}`);
  }
  return parts.join("; ");
}

/**
 * The one place values are cleaned (T-234: a trailing tab in ANTHROPIC_MODEL_ANALYSIS broke every AI call). Every value is
 * trimmed (spaces, tabs, CR/LF), and an empty or whitespace-only value counts as unset, so a blank `NAME=` line behaves
 * like an absent variable. Exception: NEXT_PUBLIC_* values are inlined into the browser bundle by the build and never
 * pass through here, so they are left as given and a stray space is reported by name instead (publicValue).
 */
export function normalizeEnv(env: EnvRecord): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (typeof value !== "string" || value.trim() === "") continue;
    out[key] = key.startsWith("NEXT_PUBLIC_") ? value : value.trim();
  }
  return out;
}
const normalize = normalizeEnv;

/** Parse `env` with `schema`. On failure throws EnvValidationError listing variable NAMES only. */
export function parseEnv<S extends z.ZodType>(scope: string, schema: S, env: EnvRecord): z.infer<S> {
  const clean = normalize(env);
  const result = schema.safeParse(clean);
  if (result.success) return result.data;
  const missing = new Set<string>();
  const invalid = new Set<string>();
  const rules: Record<string, string> = {};
  for (const issue of result.error.issues) {
    // Issue PATHS are read, and an issue message only when it is one of the schema's own fixed rule texts (an input never is).
    const name = typeof issue.path[0] === "string" ? issue.path[0] : "(root)";
    if (Object.hasOwn(clean, name)) {
      invalid.add(name);
      if (issue.code === "custom" && ENV_RULE_TEXTS.has(issue.message)) rules[name] ??= issue.message;
    } else missing.add(name);
  }
  throw new EnvValidationError(scope, [...missing].sort(), [...invalid].sort(), rules);
}

/** Core variables; in production Anthropic and Inngest are all-or-none; on a PR Preview the database is optional. */
export const parseServerEnv = (env: EnvRecord): ServerEnvWithSecrets =>
  parseEnv(
    "server environment",
    isProduction(env) ? serverEnvProductionSchema : env.APP_ENV?.trim() === "preview" ? serverEnvPreviewSchema : serverEnvSchema,
    env,
  );
export const parseClientEnv = (env: EnvRecord): ClientEnv => parseEnv("client environment", clientEnvSchema, env);

/** The Supabase URL and publishable key, or EnvValidationError (names only) where there is no database. */
export function requireSupabasePublicEnv(env: Pick<ClientEnv, (typeof SUPABASE_PUBLIC_NAMES)[number]>): {
  NEXT_PUBLIC_SUPABASE_URL: string;
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: string;
} {
  const { NEXT_PUBLIC_SUPABASE_URL: url, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: key } = env;
  if (url === undefined || key === undefined)
    throw new EnvValidationError("Supabase (no database in this deployment)", SUPABASE_PUBLIC_NAMES.filter((n) => env[n] === undefined), []);
  return { NEXT_PUBLIC_SUPABASE_URL: url, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: key };
}

/**
 * Fail-closed accessor for a connector's credentials. Call it where the connector is used (inside
 * packages/connectors), not at startup. Throws EnvValidationError naming the missing/invalid variables.
 * `runtime` is required so a caller's env subset cannot switch production off; server code passes flags derived
 * from the real process env (use requireConnectorEnv from @nichols/core/env/server).
 */
export function parseConnectorEnv<C extends ConnectorName>(
  connector: C,
  env: EnvRecord,
  runtime: RuntimeFlags,
): ConnectorEnv<C> {
  if (typeof connector !== "string" || !Object.hasOwn(connectorSchemaFactories, connector))
    throw new EnvValidationError("connector (unknown name)", [], ["(connector)"]);
  const factory = connectorSchemaFactories[connector] as (flags: RuntimeFlags) => z.ZodType;
  return parseEnv(`connector "${connector}"`, factory(runtime), env) as ConnectorEnv<C>;
}

// ---------------------------------------------------------------- optional groups (Anthropic, Inngest)

/** `missing` lists variables that are absent or invalid. */
export type GroupResult<T> = ({ configured: true } & T) | { configured: false; missing: string[] };

function resolveGroup<S extends z.ZodType>(
  scope: string,
  schema: S,
  names: readonly string[],
  env: EnvRecord,
  production: boolean,
): GroupResult<z.infer<S>> {
  try {
    return { configured: true, ...(parseEnv(scope, schema, env) as object) } as GroupResult<z.infer<S>>;
  } catch (error) {
    if (!(error instanceof EnvValidationError)) throw error;
    // Production: an absent group is "not configured", a partial one fails closed. Elsewhere: not configured.
    const clean = normalize(env);
    const absent = names.every((n) => !Object.hasOwn(clean, n));
    if (production && !absent) throw error;
    return { configured: false, missing: [...error.missing, ...error.invalid].sort() };
  }
}

/** `production` must come from the real process env (server code), never from a caller-chosen subset. */
export const resolveAnthropicEnv = (env: EnvRecord, production = isProduction(env)) =>
  resolveGroup("Anthropic", anthropicEnvSchema, Object.keys(anthropicShape), env, production);
export const resolveInngestEnv = (env: EnvRecord, production = isProduction(env)) =>
  resolveGroup("Inngest", inngestEnvSchema, Object.keys(inngestShape), env, production);
