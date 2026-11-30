// T-324: the SQL text for the SYNTHETIC rows of e2e/group-combined.spec.ts (LOCAL database only, rule 10). Pure string building, no import and no environment variable, so the same text can be proved in
// psql inside a rolled-back transaction. Every id ends in 3240xx so `CLEAN_SQL` removes exactly these rows. The rows are inserted as service_role, like the saved summaries of group-home.sql: the guard
// trigger on brief.combined_summaries (ownership, policy `summary`, the source is the owner's own non-failed briefing in the row's lane, at most 24 hours) runs for that writer too, so a row that
// is inserted here has passed every check of the table.

/** The saved summaries of e2e/fixtures/group-home.sql (the owner's current latest summary in each company). */
export const NC_SUMMARY = "00000000-0000-4000-8000-0000003110c2";
export const PKG_SUMMARY = "00000000-0000-4000-8000-0000003110c1";
/** A NEWER saved summary of the owner in NC (case 6); removed by `CLEAN_SQL`. */
export const NEWER_NC_SUMMARY = "00000000-0000-4000-8000-0000003240b1";
/** An OLDER saved summary of the owner in PKG (case 8); removed by `CLEAN_SQL`. */
export const OLDER_PKG_SUMMARY = "00000000-0000-4000-8000-0000003240b2";
/** Paragraph (combo) ids. */
export const COMBO_A = "00000000-0000-4000-8000-0000003240a1";
export const COMBO_B = "00000000-0000-4000-8000-0000003240a2";

export const LINES = ["Fixture combined line one: both companies have threads waiting on you this morning.", "Fixture combined line two: check the shared priority in each company."];

export type Copy = {
  lane: "NC" | "PKG";
  combo: string;
  /** The whole set, sorted in byte order. */
  lanes: string[];
  /** One briefing id per lane, in the order of `lanes`. */
  sources: string[];
  status?: "ready" | "failed";
  lines?: string[];
  notes?: string[];
  /** Minutes before now the copy was prepared (default 5). */
  agoMinutes?: number;
  /** Minutes from now it expires (default: 23 hours after it was prepared, inside the 24-hour CHECK). */
  expiresInMinutes?: number;
};

const q = (s: string) => `'${s.replace(/'/g, "''")}'`;

/** The matching ready set the page shows: one copy per company, same combo, same lanes, sources = each company's current latest summary of the owner. */
export function matching(over: Partial<Copy> = {}): Copy[] {
  return (["NC", "PKG"] as const).map((lane) => ({ lane, combo: COMBO_A, lanes: ["NC", "PKG"], sources: [NC_SUMMARY, PKG_SUMMARY], ...over }));
}

/** INSERT of the given copies for owner@example.test, as service_role (one transaction). */
export function insertCopies(copies: readonly Copy[]): string {
  const rows = copies.map((c) => {
    const ago = c.agoMinutes ?? 5;
    const status = c.status ?? "ready";
    const lines = status === "failed" ? [] : (c.lines ?? LINES);
    const notes = c.notes ?? [];
    const expires = c.expiresInMinutes ?? 23 * 60 - ago;
    return `(${q(c.combo)}::uuid, ${q(c.lane)}, current_setting('g324.owner')::uuid, array[${c.lanes.map(q).join(", ")}]::text[], array[${c.sources.map(q).join(", ")}]::uuid[], ${q(status)}, ${q(JSON.stringify({ lines, notes }))}::jsonb, 'synthetic-fixture', now() - interval '${String(ago)} minutes', now() + interval '${String(expires)} minutes')`;
  });
  return `begin;
select set_config('g324.owner', id::text, true) from auth.users where email = 'owner@example.test';
set local role service_role;
insert into brief.combined_summaries (combo_id, lane_id, owner_user_id, lanes, source_briefing_ids, status, content, model, prepared_at, expires_at) values
${rows.join(",\n")};
reset role;
commit;`;
}

/** INSERT of one more saved summary of the owner (same shape as the saved summaries of group-home.sql), `minutes` old: newer than the fixture's (20 minutes) or older. */
export function insertBriefing(id: string, lane: "NC" | "PKG", minutes: number, line: string): string {
  const content = JSON.stringify({ lines: [line], attention: [], deadlines: [], priorities: [{ text: `${line} priority`, reason: "Fixture reason", refs: [] }], replies: [], moreReplies: [], notes: [] });
  return `begin;
select set_config('g324.owner', id::text, true) from auth.users where email = 'owner@example.test';
set local role service_role;
insert into brief.briefings (id, lane_id, owner_user_id, trigger, status, prepared_at, window_from, window_to, content, coverage, source_refs, model)
values (${q(id)}::uuid, ${q(lane)}, current_setting('g324.owner')::uuid, 'manual', 'ready', now() - interval '${String(minutes)} minutes', now() - interval '1 day', now() - interval '${String(minutes)} minutes', ${q(content)}::jsonb, '[]'::jsonb, '[]'::jsonb, 'synthetic-fixture');
reset role;
commit;`;
}
export const INSERT_NEWER_NC_SQL = insertBriefing(NEWER_NC_SUMMARY, "NC", 2, "Fixture newer summary for Nichols Capital: one thread changed.");
/** An OLDER saved summary of the owner in PKG (3 hours): a valid source for a copy (the guard checks every source) that is not the current one. */
export const INSERT_OLDER_PKG_SQL = insertBriefing(OLDER_PKG_SUMMARY, "PKG", 180, "Fixture older summary for Pub K Group.");

/** Both companies take part: NC's policy (the seed has none) is `summary` with the email and calendar categories the saved summaries were written under; PKG's is the seed. NC is enabled. */
export const ENABLE_SQL = `update core.lanes set enabled = true where code = 'NC';
update core.lane_policies set cross_lane_summary_allowed = 'summary', llm_allowed_categories = array['email','calendar']::text[] where lane_id = 'NC';
update core.lane_policies set cross_lane_summary_allowed = 'summary' where lane_id = 'PKG';`;

/** Removes every row this spec made and puts back what it changed: the seed state of the policies (NC none and no categories, PKG summary) and the owner's roles (owner, no extra views). One transaction, local superuser, triggers off like group-home-down.sql. */
export const CLEAN_SQL = `begin;
set local session_replication_role = replica;
delete from brief.combined_summaries where combo_id::text like '00000000-0000-4000-8000-0000003240%';
delete from brief.briefings where id::text like '00000000-0000-4000-8000-0000003240%';
update core.memberships set role = 'owner', views = '{}' where lane_id in ('NC', 'PKG') and user_id = (select id from auth.users where email = 'owner@example.test');
update core.lane_policies set cross_lane_summary_allowed = 'summary' where lane_id = 'PKG';
update core.lane_policies set cross_lane_summary_allowed = 'none', llm_allowed_categories = '{}' where lane_id = 'NC';
commit;`;

/** Per test: the policy, the roles and the stored rows back to "both companies take part, nothing stored" (the NC policy stays `summary` for the next test). */
export const RESET_SQL = `begin;
set local session_replication_role = replica;
delete from brief.combined_summaries where combo_id::text like '00000000-0000-4000-8000-0000003240%';
delete from brief.briefings where id::text like '00000000-0000-4000-8000-0000003240%';
update core.memberships set role = 'owner', views = '{}' where lane_id in ('NC', 'PKG') and user_id = (select id from auth.users where email = 'owner@example.test');
update core.lane_policies set cross_lane_summary_allowed = 'summary' where lane_id in ('NC', 'PKG');
commit;`;
