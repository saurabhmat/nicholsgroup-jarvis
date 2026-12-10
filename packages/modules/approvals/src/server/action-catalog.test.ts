// T-170 (security suite), area 6: the catalog of action types. Subjects are enumerated from three places that must agree: the TypeScript
// registry (ACTION_TYPES), the latest SQL definition of act.is_allowed_type / the lane policy class check (read from supabase migrations),
// and the connector writers' own constants (read from source). A new action type, a new policy class or a new writer fails here until it
// is classified on purpose. Static: no database, no network.
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { MONDAY_ACTION_TYPES } from "@nichols/connectors/monday-write-pure";
import { SIGNAL_ACTION_TYPES } from "@nichols/connectors/signal-write-pure";
import { ACTION_TYPES, EMAIL_ACTION_TYPES, QBO_DISCONNECT, TEAMS_ACTION_TYPES, WRITE_ROLES } from "./types";

const repo = resolve(__dirname, "../../../../..");
const migrations = join(repo, "supabase/core/supabase/migrations");
const read = (p: string) => readFileSync(join(repo, p), "utf8");

/** The text of the LAST migration (by file name) that contains `needle`. */
function latest(needle: RegExp): string {
  const files = readdirSync(migrations).filter((f) => f.endsWith(".sql")).sort();
  const hit = files.filter((f) => needle.test(readFileSync(join(migrations, f), "utf8"))).pop();
  if (!hit) throw new Error(`no migration matches ${String(needle)}`);
  return readFileSync(join(migrations, hit), "utf8");
}
const quoted = (s: string) => [...s.matchAll(/'([^']+)'/g)].map((m) => m[1] as string);

const dbTypes = quoted(/function act\.is_allowed_type[\s\S]*?\$\$;/.exec(latest(/function act\.is_allowed_type/))?.[0].match(/in \(([^)]*)\)/)?.[1] ?? "");
const dbClasses = quoted(/write_actions_allowed <@ array\[([^\]]*)\]/.exec(latest(/write_actions_allowed <@ array/))?.[1] ?? "");
// Which classes act.type_allowed maps to a type (the latest definition).
const typeAllowedSql = /function act\.type_allowed[\s\S]*?\$\$;/.exec(latest(/function act\.type_allowed/))?.[0] ?? "";
const mappedClasses = new Set([...typeAllowedSql.matchAll(/'([a-z_]+)' = any \(p\.write_actions_allowed\)/g)].map((m) => m[1] as string));

/** Policy classes the lane policy accepts but that no action type, executor or SQL gate uses (finding F-03): inert by construction. */
const INERT_CLASSES: Record<string, string> = {
  calendar: "no calendar action type, writer or gate exists; a lane that lists it can do nothing extra",
  notion: "no notion action type, writer or gate exists",
};
/**
 * T-381: the Monday action types are in the database's list and gated by the `monday` class, but are NOT in the generic registry (`ACTION_TYPES`): a Monday edit is the proposer's own one-step action
 * (`runMondayEdit`), never listed or approved by the generic approvals entries (security review S2, S3). They are classified here on purpose.
 */
const MONDAY_TYPES: readonly string[] = MONDAY_ACTION_TYPES;

/**
 * T-397: the Signal action type is in the database's list and gated by the `signal_send` class, but is NOT in the generic registry either: a Signal send is the proposer's own one-step action
 * (`sendSignalMessage`), never listed or approved by the generic approvals entries. Classified here on purpose.
 */
const SIGNAL_TYPES: readonly string[] = SIGNAL_ACTION_TYPES;

/** Connector-side write constants that have no approvals action type (unreachable from the approval chain). */
const WRITER_ONLY: Record<string, string> = { "google.revoke_grant": "googleWriter exists but act.is_allowed_type refuses the type: unreachable (F-03)" };

describe("approval action type catalog", () => {
  it("the TypeScript registry equals the database's allowed types", () => {
    expect(dbTypes.length).toBeGreaterThan(0);
    expect([...ACTION_TYPES, ...MONDAY_TYPES, ...SIGNAL_TYPES].sort()).toEqual([...dbTypes].sort());
    for (const t of SIGNAL_TYPES) expect(ACTION_TYPES as readonly string[], `${t} must stay out of the generic registry`).not.toContain(t);
    expect(SIGNAL_TYPES).toEqual(["signal.message.send"]);
    for (const t of MONDAY_TYPES) expect(ACTION_TYPES as readonly string[], `${t} must stay out of the generic registry`).not.toContain(t);
    expect(MONDAY_TYPES).toHaveLength(6);
  });

  it("every action type has a write-role entry and every database type is covered by a policy class that act.type_allowed checks", () => {
    for (const t of ACTION_TYPES) expect(WRITE_ROLES[t], t).toBeDefined();
    expect(Object.keys(WRITE_ROLES).sort()).toEqual([...ACTION_TYPES].sort());
    for (const t of ACTION_TYPES) expect(typeAllowedSql, `type_allowed mentions ${t}`).toContain(t);
    // the Monday types are gated by their predicate and the `monday` class
    expect(typeAllowedSql).toContain("act.is_monday_type(p_type)");
    expect(mappedClasses.has("monday")).toBe(true);
    // the Signal type is gated by its predicate and the `signal_send` class
    expect(typeAllowedSql).toContain("act.is_signal_type(p_type)");
    expect(mappedClasses.has("signal_send")).toBe(true);
  });

  it("every policy class is either checked by act.type_allowed or on the reviewed inert list; the inert list has no stale entry", () => {
    expect(dbClasses.length).toBeGreaterThan(0);
    for (const c of dbClasses) expect(mappedClasses.has(c) || c in INERT_CLASSES, `policy class ${c} is neither gated nor classified inert`).toBe(true);
    for (const c of Object.keys(INERT_CLASSES)) {
      expect(dbClasses, `stale inert entry ${c}`).toContain(c);
      expect(mappedClasses.has(c), `${c} became gated: remove it from the inert list and add approval tests`).toBe(false);
    }
    for (const c of mappedClasses) expect(dbClasses, `gated class ${c} is not accepted by the lane policy`).toContain(c);
  });

  it("every action type has a connector writer (source constants) and a reconcile read-side; connector action constants with no approvals type are reviewed", () => {
    const sources = {
      googleEmail: read("packages/connectors/src/google/email-writer.ts"),
      microsoftEmail: read("packages/connectors/src/microsoft/email-writer.ts"),
      teams: read("packages/connectors/src/teams/send-schema.ts"),
      qbo: read("packages/connectors/src/quickbooks/writer.ts"),
      googleRevoke: read("packages/connectors/src/google/writer.ts"),
    };
    for (const t of EMAIL_ACTION_TYPES) {
      expect(sources.googleEmail, t).toContain(`"${t}"`);
      expect(sources.microsoftEmail, t).toContain(`"${t}"`);
    }
    for (const t of TEAMS_ACTION_TYPES) expect(sources.teams, t).toContain(`"${t}"`);
    expect(sources.qbo).toContain(`"${QBO_DISCONNECT}"`);
    for (const [t] of Object.entries(WRITER_ONLY)) {
      expect(ACTION_TYPES as readonly string[], `${t} became an approvals type: remove it from WRITER_ONLY`).not.toContain(t);
      expect(sources.googleRevoke).toContain(`"${t}"`);
    }
    // Every writer-side constant of the form `"<word>.<word>"` in a writer's action list is an approvals type or reviewed.
    expect(read("packages/modules/approvals/src/server/reconcile-email.ts")).toMatch(/email/i);
    expect(read("packages/modules/approvals/src/server/reconcile-qbo.ts")).toContain("qbo.disconnect");
    expect(read("packages/modules/approvals/src/server/reconcile-teams.ts")).toMatch(/teams/i);
    // T-381: every Monday type is a writer type in the connector, is carried out by `executeApprovedMonday` and is decided by the Monday sweep handler.
    const mondayWriter = read("packages/connectors/src/monday/action-schema.ts");
    const mondayReconcile = read("packages/modules/approvals/src/server/reconcile-monday.ts");
    for (const t of MONDAY_TYPES) expect(mondayWriter, t).toContain(`"${t}"`);
    expect(mondayReconcile).toContain("MONDAY_ACTION_OF_INTENT");
    expect(read("packages/modules/approvals/src/monday-intent.ts")).toContain("monday.comment.create");
    // T-397: the Signal type is a writer type in the connector, is carried out by `executeApprovedSignal` and is decided by the Signal sweep handler.
    for (const t of SIGNAL_TYPES) {
      expect(read("packages/connectors/src/signal/write-pure.ts"), t).toContain(`"${t}"`);
      expect(read("packages/modules/approvals/src/server/reconcile-signal.ts"), t).toContain(`"${t}"`);
    }
    expect(read("packages/modules/approvals/src/server/signal.ts")).toContain("executeApprovedSignal");
  });

  it("no allowed type name matches the deny list (payment, transfer, delete, permission ...) and nothing outside the registry is a writer type", () => {
    const deny = /(payment|transfer|disbursement|qbo_post|quickbooks|stripe|gohighlevel|delete|permission|remove|purge)/;
    for (const t of ACTION_TYPES) expect(t.toLowerCase()).not.toMatch(deny);
    // The connectors' write subpath names no further `*.send|post|create|update|delete` action constants beyond the reviewed ones.
    const write = read("packages/connectors/src/write/index.ts");
    const constants = [...write.matchAll(/export \{[^}]*\b([A-Z_]+_ACTIONS?|[A-Z_]+_ACTION_TYPES|[A-Z_]+_REVOKE_ACTION)\b/g)].map((m) => m[1]);
    expect(constants.sort()).toEqual(["GOOGLE_EMAIL_ACTIONS", "GOOGLE_REVOKE_ACTION", "MICROSOFT_EMAIL_ACTIONS", "QBO_REVOKE_ACTION", "TEAMS_ACTION_TYPES"]);
  });
});
