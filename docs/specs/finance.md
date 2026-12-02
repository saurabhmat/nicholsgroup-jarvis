# Spec — Finance (M3 Business Performance)

Status: proposed (planner output, T-075). Owner: Saurabh. Users: Robert (owner), Sophie (finance_operator), Saurabh (admin_technical, no content).
Refines backlog T-055 – T-060, T-080 – T-097. Read `CLAUDE.md`, `docs/pilot-scope.md` and `docs/plan-review.md` §7 (D-2, D-9) first.

## 1. Purpose

Give Robert and Sophie one trustworthy view of Pub K Group (PKG) finance: cash (book balance), AR/AP, P&L, subscription revenue (MRR and churn from Stripe), paid subscribers (GoHighLevel) and a controls panel. Every figure is computed by SQL over synced source data, carries its source and `as_of`, and ties out to QuickBooks reports and Sophie's weekly cash report for two consecutive weeks (success criterion 1).

## 2. Scope

In scope (Release A, PKG only, built multi-lane):
- Normalised finance tables, metric views and functions, immutable snapshots with sign-off.
- Query layer used by the UI and the AI tools (the only read path).
- Jobs: sync, QBO reports, weekly cash (Sat–Fri), monthly close, daily controls.
- Dashboard, detail pages, weekly report + sign-off, tie-out pages.

Out of scope:
- Any write to QuickBooks, Stripe or GoHighLevel (rule 5, rule 13). Distribution of the weekly report is an email proposal handled by `docs/specs/approvals.md`.
- Plaid / live bank balances; Nichols Law, TimeSolv, intercompany, consolidated owner view (other lanes, later, by configuration).
- Revenue from GoHighLevel (never; rule 8). Payroll, compensation, trust ledgers, account or routing numbers (never stored).
- AI-written figures. The assistant reads figures through `packages/modules/finance` tools (see `assistant.md`).

## 3. Non-negotiables applied here

- Every function, view, job and tool takes `laneId` (`p_lane_id` in SQL). DB clients come from the lane router. All company settings are read from `lane_config`; no PKG ids in code.
- Money `numeric(18,2)`; time `timestamptz`; months and weeks computed in America/New_York; business week Sat–Fri.
- Cash is always labelled "book balance" (column `book_balance`, API field `bookBalance`, UI label "Book balance"). Never "bank balance".
- Stripe is the source of revenue and MRR. GoHighLevel is the source of subscriber status and has no money columns. The two are never added together; a mismatch is a control flag, not a merge.
- Only the finance normalisers and snapshot jobs (service role, jobs only) and the named security-definer user functions (`fin.sign_off_snapshot`, the reconciliation entry function, tie-out reference entry) write `fin.*`. Every security-definer function sets `search_path = pg_catalog, fin, core` (explicit, no `public`) and is tested for it. AI output and the browser never write `fin.*`.
- Metric views are `security_invoker = true` and filter `lane_id`; functions take `p_lane_id` and are `security invoker` unless they are the sign-off functions (below).

## 4. Metric definitions (authoritative)

### 4.1 Pilot KPI list (D-2, recorded Oct 24, 2026)

| KPI id (`lane_config.kpis`) | Definition | Source |
|---|---|---|
| `cash_book_balance` | Book balance per bank-type account, shown in full under the legally owning entity (D-18). Never allocated, never labelled "bank balance". | QBO |
| `ar_total`, `ar_over_30` | Open invoice balance; AR over 30 = balance more than 30 days past due (buckets 31–60, 61–90, 90+). | QBO |
| `ap_due_14d` | Open bill balance with due date on or before today + 14 days (ET date); overdue bills included and shown as a sub-line. | QBO |
| `pnl_mtd`, `pnl_ytd` | P&L for the month-to-date and year-to-date, accounting method from `lane_config`. | QBO |
| `mrr` | See 4.2. | Stripe |
| `revenue_churn_pct` | See 4.2. | Stripe |
| `customer_churn_pct` | See 4.3. Hidden as "Pending definition (D-3)" until D-3 is decided. | GoHighLevel |
| `paid_subscribers`, `subscribers_new_week`, `subscribers_cancelled_week` | Count of GoHighLevel paid subscribers (rule from D-3) and the business-week new/cancelled counts. | GoHighLevel |
| `controls_*` | Unreconciled items >30 days, disconnected feeds, uncategorised transactions (plus the extra controls in 4.5). | QBO + core |

The KPI list per lane lives in `lane_config.kpis` (T-011). D-2's "Monthly churn" is delivered as the two figures above.

### 4.2 MRR and revenue churn (D-9, Stripe)

Month = calendar month in America/New_York. **Start of month = 00:00 America/New_York on the 1st** (decided Oct 24, 2026). The month-end instant is the start of the next month, so one month's end MRR equals the next month's start MRR. November 2026 is a 721-hour month (DST ends Nov 1 at 02:00), and 00:00 on Nov 1 is still EDT; both are test cases.

- **MRR** = sum of active Stripe subscriptions, normalised to monthly (annual ÷ 12, quarterly ÷ 3), after recurring coupons. Excludes trials, 100%-discounted subscriptions and one-off charges. PKG products only, via `lane_config`.
  - Normalisation, per subscription item: `unit_amount × quantity` converted by price interval: month ÷ `interval_count`; year ÷ 12 ÷ `interval_count`; week × 52 ÷ 12 ÷ `interval_count`; day × 365 ÷ 12 ÷ `interval_count`. Each version row's `mrr` is rounded once to `numeric(18,2)` with `round(x, 2)` (half away from zero) when the version is written; sums add the rounded row values and are never re-rounded.
  - Recurring coupons: a `percent_off` or `amount_off` coupon with duration `forever`, or `repeating` and not yet expired at the instant, reduces MRR. `amount_off` is normalised like a price and capped so MRR is not negative. `once` coupons are ignored. The discount is applied to the subscription's PKG items pro rata.
  - Excluded: status `trialing`, items on non-PKG products (by entity mapping), metered/usage prices (flagged in controls), non-USD subscriptions (flagged), tax, shipping, one-off invoice items. Flagged under `unsupported_billing` instead of guessed: customer-level discounts, multiple `discounts[]` entries on one subscription (applied in Stripe's order only when all are recurring percent/amount coupons, otherwise flagged), and tiered/volume prices or `unit_amount_decimal` prices that cannot be reduced to a unit amount.
  - Status flags per version: **active** = `active` or `past_due` (contributes MRR); **live** = active, `unpaid` or `paused` (still a customer, may contribute 0); **ended** = `canceled` or `incomplete_expired`. `trialing` and `incomplete` are not live. `mrr` is stored as 0 whenever `is_active = false`. A subscription whose MRR is 0 because of a 100% discount is active but contributes 0 and is not "churned".
- **Churned MRR** = MRR of subscriptions cancelled or ended in the month (narrow D-9 reading: the subscription is `canceled`/ended; effective end, not a scheduled `cancel_at_period_end`). A subscription that becomes `unpaid` or `paused` is not churned: its MRR drops to 0 and shows as contraction, and resuming shows as expansion (open question Q-F2).
- **Revenue churn %** = churned MRR ÷ MRR at the start of the month. Null when start MRR is 0.
- **Net new MRR** = new + expansion − contraction − churned. Invariant tested on every fixture and as a property test: `end_mrr = start_mrr + net_new_mrr`.

Month movement classification, per subscription and entity, comparing the snapshot at the start instant (`ts0`) with the snapshot at the end instant (`ts1`):

| Situation | Movement |
|---|---|
| Live at `ts0` and not ended at `ts1` (including 0 → >0 or >0 → 0 through coupons, `unpaid`, `paused`, resume) | Expansion if MRR rose, contraction if it fell, by `mrr(ts1) − mrr(ts0)`. Price, quantity or coupon changes only count through this month-start vs month-end comparison (decided Oct 24, 2026). |
| Live at `ts0` and ended by `ts1` (cancelled or ended in the month) | Churned = `mrr(ts0)` (0 if it was already contributing 0). |
| Not live at `ts0` (no subscription, trial, incomplete) and live at `ts1` with MRR >0 (new subscription, trial converted) | New = `mrr(ts1)`. |
| Not live at `ts0` and not live at `ts1` (ended, or still trialing), but active with MRR >0 at some point inside the month | **Counts as both new and churned** (decided Oct 24, 2026), each equal to the MRR at first activation. |
| Anything else | No movement. |

Intra-month changes that never appear at a month boundary are ignored by design, which is what makes the invariant hold. A customer who cancels one subscription and starts another in the same month shows as churned plus new. The current month is "month to date": end instant = now, flagged `is_final = false` until the month closes and its snapshot is signed.

### 4.3 Subscribers and customer churn (GoHighLevel)

- **Paid subscriber** = a GoHighLevel contact meeting the lane's rule in `lane_config` (tag / pipeline stage / product, combinable), evaluated by T-060. The rule itself is open decision **D-3**. APK/PKI tags and products are excluded (D-17).
- **Customer churn %** = subscribers cancelled in the month ÷ subscribers active at the start of the month. Subscribers come from **GoHighLevel**, not Stripe (decided Oct 24, 2026, so this KPI **waits on D-3**). Same-month start + cancel counts as new **and** cancelled, as in 4.2. The percentage is not clamped and can exceed 100%; the UI shows the raw value with a tooltip explaining why. Start instant as in 4.2.
- Weekly counts (`new`, `cancelled`, `trial_to_paid`, `failed_payment`) use the business week `fin.business_week` (Sat 00:00 – Fri 23:59:59 ET).
- GoHighLevel never contributes an amount. The Stripe-vs-GoHighLevel difference in active customer count is shown only in the controls panel.

### 4.4 Cash, AR/AP, P&L

- Cash: latest QBO book balance per bank-type account from the Balance Sheet report cache (`as_of` of the report), shown under the owner entity from `lane_config` bank-account mapping (D-18). A bank account mapped to an entity that is not the account's actual owner is shown as is; no allocation. Shared accounts are flagged in controls.
- AR/AP: split by QBO class (D-18), else by customer/vendor mapping in `lane_config`. If the Reports API cannot filter aging by class (open, plan-review §3), aging is computed from class-tagged `fin.invoices` / `fin.bills` and tied to a class-filtered report Sophie runs in QBO.
- P&L MTD/YTD: from `fin.report_cache` (class-filtered), `as_of` and accounting method shown. Entity split as above.
- Stripe revenue by product (month, net of refunds) is a separate view from MRR and is the only revenue figure besides MRR. Payouts are shown at account level and never split by entity (D-18).

### 4.5 Controls panel

Each control returns `{code, status: ok|warn|red, value, threshold, detailRefs[], asOf}`. Thresholds come from `lane_config.controls` (defaults in brackets).
1. `unreconciled_over_30d`: bank accounts whose last reconciliation is older than 30 days (default 30). QBO's API does not expose reconciliation state reliably, so the source is `fin.reconciliation_status` entered by Sophie (audited), until T-051/T-052 prove otherwise.
2. `disconnected_feeds`: connectors (QBO, Stripe, GHL) in error or without a successful sync for more than N hours (default 36), from `core.connections` / `core.sync_runs`. Bank-feed health inside QBO is not available through the API.
3. `uncategorized_transactions`: count and sum of transactions posted to QBO "Uncategorized …" accounts in the open period.
4. `stripe_vs_ghl_count_mismatch`: distinct Stripe customers with an active PKG subscription vs GoHighLevel paid subscribers; flag when the difference exceeds the lane threshold. No merging.
5. `shared_bank_account`: a bank account used by more than one entity (D-18).
6. `period_lock`: books closed-through date vs expected.
7. `unmapped_entity`: rows (invoices, bills, transactions, Stripe items, GHL contacts) that resolve to no entity in the mapping.
8. `unsupported_billing`: metered or non-USD Stripe items excluded from MRR.
Red flags emit a `finance.red_flag` notification event (T-161) with template text and lane code only.

## 5. Data model

All tables: `lane_id text not null references core.lanes`, RLS on, AAL2 required, policy `lane_id = any(core.allowed_lanes(auth.uid(), 'finance'))`. Read roles: owner, finance_operator, and viewers with the named `finance` view. `admin_technical` has no finance content view; it sees sync health only. No `authenticated` insert/update/delete on any `fin.*` table; writers are the service role in jobs (`getLaneJobClient(laneId)`) and the sign-off functions below. Every table has pgTAP RLS tests including cross-lane denial and AAL1 denial (T-013 catalog test enforces this).

Entity: every row that can belong to an entity has `entity_code text` set by the normaliser from the `lane_config` mapping (`'PKG'`, `'APK'`, `'PKI'`, or `'unmapped'`). PKG views filter `entity_code = <the lane's own entity>`; they do not hide other entities' rows from the controls.

### Part 1 — ledger and reports (T-055, T-056)

| Table | Key columns |
|---|---|
| `fin.accounts` | `id`, `lane_id`, `source_id` (QBO Id), `name`, `type`, `subtype`, `is_bank`, `entity_code`, `owner_entity_code` (from bank-account mapping), `active`. No account or routing numbers (field allowlist test). |
| `fin.transactions` | `id`, `lane_id`, `source_id`, `txn_type`, `txn_date date`, `posted_at timestamptz`, `account_id`, `class_id`, `entity_code`, `amount numeric(18,2)`, `is_uncategorized`, `voided`, source refs. |
| `fin.invoices` | `source_id`, `customer_id`, `issue_date`, `due_date`, `total`, `balance numeric(18,2)`, `class_id`, `entity_code`, `voided`. |
| `fin.payments` | `source_id`, `invoice_id`, `paid_at`, `amount`, `entity_code`. |
| `fin.bills` | `source_id`, `vendor_id`, `issue_date`, `due_date`, `total`, `balance`, `class_id`, `entity_code`, `voided`. |
| `fin.report_cache` | `report` (`pnl`, `balance_sheet`, `cash_flow`, `ar_aging_summary`, …), `params jsonb` (range, method, class), `params_hash`, `payload jsonb`, `as_of timestamptz`, `fetched_at`. Unique `(lane_id, report, params_hash, as_of)`. |
| `fin.reconciliation_status` (new, T-191) | `account_id`, `last_reconciled_on date`, `entered_by`, `entered_at`, `note`. Insert-only (history); latest wins; entries audited. Written by a security-definer function restricted to finance_operator and owner. |

`fin.accounts.book_balance` is not stored on the account; the cash view reads the Balance Sheet cache (and cross-checks against the transactions ledger in tests).

### Part 2 — subscriptions (T-057, T-190, T-058, T-060)

| Table | Key columns |
|---|---|
| `fin.stripe_subscriptions` | Current state: `source_id`, `customer_id`, `status`, `currency`, `livemode`, `start_date`, `canceled_at`, `ended_at`, `cancel_at_period_end`, `trial_end`, `entity_code` (null = mixed, see items), `created`, `event_version`. |
| `fin.stripe_subscription_items` | `subscription_id`, `item_id`, `price_id`, `product_id`, `entity_code`, `interval`, `interval_count`, `unit_amount numeric(18,2)`, `quantity`, `usage_type`, `currency`. |
| `fin.stripe_discounts` | `subscription_id`, `coupon_id`, `percent_off numeric`, `amount_off numeric(18,2)`, `duration` (`forever|repeating|once`), `duration_in_months`, `starts_at`, `ends_at`. |
| `fin.stripe_subscription_versions` (T-190) | **History used for point-in-time MRR.** Grain: subscription × entity. `subscription_id`, `entity_code`, `valid_from timestamptz`, `valid_to timestamptz null`, `status`, `is_active`, `is_live`, `is_ended` (bools), `mrr numeric(18,2)` (after recurring coupons, normalised, rounded per row, 0 when not active), `product_ids text[]`, `cause` (event id). A version is closed and a new one opened on each change of status, items, quantity, price, coupon or coupon expiry. Exclusion constraint on `(lane_id, subscription_id, entity_code, tstzrange(valid_from, valid_to))`: no overlapping ranges. Rebuilt idempotently from `raw.source_records` events; backfilled from the subscription's current state plus Stripe events (`events` list only reaches back 30 days, so the initial backfill derives start state from `created`, `start_date` and invoice line history; documented in T-190). |
| `fin.stripe_invoices`, `fin.stripe_charges`, `fin.stripe_refunds`, `fin.stripe_payouts` | Revenue and payout facts, `numeric(18,2)`, `created timestamptz`, `product_id` per invoice line, `entity_code`. Payouts have no entity (account level). |
| `fin.subscriber_status` (T-060) | Current state per GHL contact: `contact_id`, `product_key`, `entity_code`, `is_paid`, `since`, `trial`, `last_event_at`. **No revenue or amount columns** (pgTAP column check). |
| `fin.subscriber_events` (T-060) | Append-only history: `contact_id`, `product_key`, `entity_code`, `event` (`new|cancelled|trial_to_paid|failed_payment`), `occurred_at timestamptz`, `rule_version`. Point-in-time membership and customer churn are reconstructed from this table. |

Test vs live: Stripe rows carry `livemode`; views filter to the value in `lane_config.stripe.livemode` (staging uses test mode).

### Part 3 — snapshots, tie-out (T-089, T-094)

| Table | Key columns |
|---|---|
| `fin.snapshots` | `id`, `lane_id`, `kind` (`weekly|monthly`), `period_start`, `period_end` (`timestamptz`), `version int`, `payload jsonb` (figures + source refs + `as_of` per figure + definitions version), `payload_sha256`, `generated_at`, `generated_by` (job or user), `restates_snapshot_id`. **Insert-only for every role** (trigger blocks update, delete, truncate). Unique `(lane_id, kind, period_start, version)`. |
| `fin.snapshot_signoffs` | `snapshot_id`, `lane_id`, `signed_by`, `signed_at`, `role`, `payload_sha256_seen`, `note`. Insert-only, unique per snapshot. Created only by `fin.sign_off_snapshot(p_lane_id, p_snapshot_id, p_hash_seen)`: security definer, requires AAL2 with a recent TOTP (step-up), role finance_operator or owner on the lane, and `p_hash_seen` = stored hash. Audited. |
| `fin.tieout_reference` | Manual reference figures from Sophie's report: `period_start`, `kpi`, `entity_code`, `value numeric(18,2)`, `entered_by`, `entered_at`, `source_note`. Insert-only (corrections are new rows); audited. |

Snapshot figures are never edited. A correction after sign-off is a new version with `restates_snapshot_id`, which needs its own sign-off. The weekly report of week W is generated **Saturday 06:00 America/New_York for the week just ended** (so late Friday activity is included) and signed by Sophie or Robert; unsigned snapshots are marked "Draft" everywhere.

### Business calendar functions (T-080)

`fin.business_week(ts timestamptz) returns (week_start timestamptz, week_end timestamptz)`, week_end exclusive (next Saturday 00:00 ET); `fin.month_start(d date) = (date_trunc('month', d)::timestamp) at time zone 'America/New_York'`, `fin.next_month_start(d date)` (same with `+ interval '1 month'` applied to the local timestamp before the zone conversion), `fin.ytd_start(d date)`, `fin.et_date(ts timestamptz) = (ts at time zone 'America/New_York')::date`. All `p_month` and `p_ts` conversions happen in America/New_York and never depend on the session `timezone`; pgTAP runs every case with `set timezone = 'UTC'` and with `'Asia/Tokyo'` and must get identical results. `p_month` is any date in the month.

## 6. SQL views and functions

All take `p_lane_id`; views are `security_invoker`, include `lane_id` and are queried only with `lane_id = $1` by the query layer. The db-engineer implements; the shapes below are the contract.

- `fin.v_cash_book_balance` → `(lane_id, owner_entity_code, account_id, account_name, book_balance, as_of)`. Every account in full under its legally owning entity.
- `fin.v_ar_aging` → `(lane_id, entity_code, bucket, balance, invoice_count, as_of)`; buckets `current, 1_30, 31_60, 61_90, 90_plus`; `fin.ar_over_30(p_lane_id, p_entity)` sums 31+.
- `fin.v_ap_aging`, `fin.v_ap_due_14d` → `(lane_id, entity_code, due_14d_total, overdue_total, bill_count, as_of)` using `fin.et_date(now()) + 14`.
- `fin.pnl(p_lane_id, p_entity, p_from, p_to)` over the report cache; `fin.v_pnl_mtd`, `fin.v_pnl_ytd`.
- `fin.mrr_at(p_lane_id, p_entity, p_ts)` → `numeric(18,2)`; `fin.subscription_state_at(p_lane_id, p_entity, p_ts)` → `(subscription_id, is_active, mrr)` from `fin.stripe_subscription_versions where valid_from <= p_ts and (valid_to is null or valid_to > p_ts)`.
- `fin.mrr_movements(p_lane_id, p_entity, p_month date)` → `(month_start, is_final, start_mrr, new_mrr, expansion_mrr, contraction_mrr, churned_mrr, end_mrr, net_new_mrr, revenue_churn_pct)`, implemented as in this sketch:

```sql
with b as (select fin.month_start(p_month) ts0, fin.next_month_start(p_month) ts1),
s0 as (select * from fin.subscription_state_at(p_lane_id, p_entity, (select ts0 from b))),
s1 as (select * from fin.subscription_state_at(p_lane_id, p_entity, (select ts1 from b))),
mid as ( -- active with mrr>0 at any version inside the month
  select subscription_id, (array_agg(mrr order by valid_from))[1] as first_mrr
  from fin.stripe_subscription_versions v, b
  where v.lane_id = p_lane_id and v.entity_code = p_entity and v.is_active and v.mrr > 0
    and v.valid_from < b.ts1 and (v.valid_to is null or v.valid_to > b.ts0)
  group by 1)
select ... case
  when coalesce(s0.is_live,false) and not coalesce(s1.is_ended,false) then delta -> expansion/contraction
  when coalesce(s0.is_live,false) and coalesce(s1.is_ended,false) then churned = s0.mrr
  when not coalesce(s0.is_live,false) and coalesce(s1.is_live,false) and s1.mrr>0 then new = s1.mrr
  when not coalesce(s0.is_live,false) and not coalesce(s1.is_live,false) and mid.first_mrr is not null
       then new = churned = mid.first_mrr
end
```
  For the current month `ts1` is `least(next_month_start, now())` and `is_final = false`.
- `fin.v_mrr_monthly` → one row per month since `lane_config.metrics.start_month`, using `fin.mrr_movements`.
- `fin.subscriber_state_at(p_lane_id, p_entity, p_ts)` from `fin.subscriber_events` (and the lane's `rule_version`); `fin.subscriber_movements(p_lane_id, p_entity, p_month)` → `(start_count, new_count, cancelled_count, end_count, customer_churn_pct, is_final, status)` where `status = 'pending_definition'` while the lane has no `paid_subscriber_rule`. Subscribers are counted per distinct contact (see open question Q-F4).
- `fin.v_subscribers_week` → `(week_start, product_key, new, cancelled, trial_to_paid, failed_payment, active_end)`; no money columns (pgTAP).
- `fin.v_stripe_revenue_month` → `(month_start, product_id, entity_code, gross, refunds, net)`; `fin.v_stripe_payouts` account level.
- `fin.v_controls` → rows per 4.5. `fin.v_tieout(p_lane_id, p_week)` → `(kpi, entity_code, portal_value, qbo_value, reference_value, diff_portal_qbo, diff_portal_ref, within_tolerance)`; tolerance from `lane_config.tieout.tolerance` (default 0.00).

Required SQL tests: movements invariant, DST months (Mar, Nov 2026), year boundary, `business_week` (Fri 23:59:59 vs Sat 00:00 ET), tie to fixture reports, `security_invoker` behaviour (a non-member gets zero rows), no money columns on subscriber views, no `book`/`bank` mislabel (column-name check).

## 7. Query layer (T-081)

`packages/modules/finance/domain`, lane-scoped, the only path used by UI and AI tools:

```ts
type FinanceResult<T> = {
  laneId: LaneId;
  figures: T;                         // numbers as strings with 2 decimals, plus display strings
  sources: SourceRef[];               // { kind: 'qbo_report'|'stripe'|'ghl'|'fin_view', ref, asOf }
  asOf: string;                       // min as_of of the sources used
  freshness: 'live' | 'cached' | 'stale';   // thresholds in lane_config
  status: 'ok' | 'pending_definition' | 'no_data';
  notes: string[];                    // e.g. "book balance", "month to date, not final"
};
getCashBookBalance(ctx, laneId, opts)   getArAging(ctx, laneId, opts)   getApAging(...)   getPnl(...)
getMrr(ctx, laneId, month)              getSubscribers(ctx, laneId, week)   getControls(ctx, laneId)
getTieOut(ctx, laneId, week)            getSnapshot(ctx, laneId, id)
```
Every function calls `requireLane` / `requireRole`, takes its client from `getLaneClient`, validates input with Zod, and returns display strings produced server-side (so the assistant can quote them verbatim). Any `"use cache"` use includes `laneId` and the role in the key.

## 8. Connector calls

Only through `packages/connectors/*`, read-only (`read`/`sync`; no `prepareWrite` for finance):
- QuickBooks: see 8.1.
- Stripe: customers, products, prices, subscriptions, invoices, charges, refunds, payouts, balance transactions, plus webhooks (T-054, T-058).
- GoHighLevel: contacts, tags, pipelines/opportunities, products, orders/subscriptions (T-059).
Normalisers read `raw.source_records` only, never call providers.

### 8.1 QuickBooks Online (decided Oct 28, 2026; `docs/plan-review.md` §7)

**App and connections.** One Intuit app ("Jarvis", scope `com.intuit.quickbooks.accounting` only) serves every company. Each company file is a separate `core.connections` row in its lane, with its own realmId and Vault-held tokens. It is connected through the in-app OAuth flow only (no OAuth Playground or offline tokens). The realm for a lane lives in `lane_config`; a callback for a different realm is rejected.

| Environment | Intuit keys | Company |
|---|---|---|
| Local/dev and all tests | sandbox (`INTUIT_ENVIRONMENT=sandbox`) | sandbox company; tests use recorded fixtures with synthetic values |
| Staging (Vercel custom environment `Staging`, branch `staging`, `staging.portal.pub-k.org`; H-023) | production keys, only in this environment (`APP_ENV=staging`) | live Pub K Group file for the Nov 16–25 tie-out (H-024); data stays in the staging Supabase project |
| Preview (PR deployments, `APP_ENV=preview`) | sandbox only | sandbox company or none; no staging Supabase values |
| Production | production | at go-live |

Companies: PKG now; Nichols Law later; Ask Pub K, Pub K Institute and Nichols Capital are either separate files (Sophie grants access or connects them) or classes in the PKG file (D-8).

**Read-only scope.** Accounting API only; no Payments, no Payroll; no create, update, delete or batch calls (the client exposes none). Entities: Account, Invoice, Bill, Payment, BillPayment, Purchase, Deposit, JournalEntry, Customer, Vendor, Class, CompanyInfo, Preferences. Reports: ProfitAndLoss, BalanceSheet, CashFlow, AgedReceivables, AgedPayables (aging drill-down comes from `fin.invoices` / `fin.bills`, not the detail reports).

**Sync.**
- Webhook (`intuit-signature` verified, idempotent) → targeted CDC fetch of the changed entities (T-053).
- Backup CDC poll every 4 hours per connection, from a stored last-changed timestamp. A cursor older than Intuit's 30-day CDC window triggers a full reload (T-051, T-090).
- Nightly full report pull, plus one before `fin.weekly_cash` (T-052, T-090). QuickBooks backup CDC poll every `lane_config.finance.qbo_sync.interval_hours` hours (1, 2, 3, 4, 6, 8 or 12; default 4) per usable connection (T-090).
- No sync for a connection in `reconnect_required`.

**Edition features.** Preferences are read on connect and on every sync. Class tracking, location tracking and multicurrency are stored on the connection. With class tracking off or unavailable, reports are fetched unsplit and the query layer returns unsplit figures with a warning note (never an error). The entity split by customer mapping still applies where configured. Nothing depends on multicurrency or sales tax.

**Failures.**
- Transient errors (5xx, network, 429 with `Retry-After`) retry with capped exponential backoff.
- `invalid_grant` and revoked or expired refresh tokens set `reconnect_required`, stop syncing and notify the admin. They are never retried.
- 400 Fault/Error, 403 and 404 fail with a message.
- Every response's `intuit_tid` is logged. API errors go to `core.connector_api_errors` and Sentry without tokens or personal data, and are exportable (CSV/JSON) for Intuit support (T-196).
- Settings → Connections and every QuickBooks error banner carry "Contact support" (`mailto:it@pub-k.org`) (T-197).

**Access.** QuickBooks-derived data needs AAL2, and is visible only to members of that company's lane (RLS). It is fetched over HTTPS only, never over Realtime or WebSockets. Cross-company figures appear only in the owner's consolidated summary, which is not in the pilot. `INTUIT_*` variables are server-only.

The full checklist is QB-1 – QB-20 in `docs/backlog.md` Phase A5. All of it must pass on the sandbox company before any real file is connected.

## 9. Jobs (Inngest; each takes `laneId`, per-connection concurrency key)

| Job | Trigger | Behaviour |
|---|---|---|
| `fin.sync` | schedule per enabled lane from `lane_config`, plus webhook events; QuickBooks backup CDC poll every 4 hours per connection | run connector syncs, normalise, rebuild `fin.stripe_subscription_versions` incrementally; idempotent; `core.sync_runs` rows; skips connections in `reconnect_required`. |
| `fin.qbo_reports` | nightly full report pull per QuickBooks connection + before weekly cash | fetch reports into `fin.report_cache`. |
| `fin.weekly_cash` | cron Saturday, time from `lane_config.finance.weekly_cash_time` (default 06:00 ET, `TZ=America/New_York`), for the business week that ended at 00:00 that Saturday; the payload stores `period_start` and `period_end` as instants (week_end exclusive) and each figure's `as_of` | ensure fresh reports, build the Sat–Fri snapshot (cash by account as book balance at week end and start, Stripe payouts in the week at account level, AR/AP totals, AR >30, AP due 14d, subscribers new/cancelled for the week, controls summary), store PDF/CSV in private per-lane Storage (derived figures only), notify Sophie "report ready to sign off". Distribution only via an email proposal (D-14 open). |
| `fin.monthly_close` | `lane_config.finance.monthly_close_trigger` (`day_of_month:N` or `manual`) | final-month snapshot incl. MRR movements and subscriber movements, `is_final = true`. |
| `fin.controls_daily` | daily | evaluate controls; emit red-flag events. |

Failures are logged in `core.sync_runs`, alert admin_technical, and never produce partial snapshots (a snapshot is written in one transaction after all sources are fresher than the staleness threshold; otherwise the job writes nothing and notifies).

## 10. UI (App Router; navigation per D-15 once approved)

- `/finance` dashboard: KPI cards from `lane_config.kpis`, each with source chip, freshness badge and "as of". Cash cards read "Book balance". Customer churn card reads "Pending definition (D-3)" while `status = 'pending_definition'`. MTD figures labelled "month to date".
- `/finance/cash`, `/finance/ar-ap` (TanStack Table, bucket drill-down), `/finance/pnl`, `/finance/subscriptions` (Recharts: MRR waterfall new/expansion/contraction/churned, subscribers by week), `/finance/controls`.
- `/finance/reports`: weekly and monthly snapshots; detail shows payload, hash, sign-off state; "Sign off" requires step-up (T-020) and shows the hash being signed.
- `/finance/tie-out`: portal vs QBO vs reference per KPI per week, pass/fail; "Enter reference figure" form (finance_operator, owner), audited.
- All data via the query layer; Playwright: AAL1 user redirected, viewer without `finance` view denied, label "Book balance" present.

## 11. Edge cases

- Refunds and credit notes affect revenue, not MRR. Voided QBO records excluded; deleted QBO records handled by CDC.
- Stripe events arrive out of order: versions are rebuilt by `created`/event version, not arrival time.
- Subscription schedules: a future phase becomes a version at its start time. Multi-item subscriptions that span entities produce one version row per entity.
- QBO backdated edits in a closed period: flagged by `period_lock`; signed snapshots are not changed (restatement versions).
- Stale source: figures show "stale" and the weekly job refuses to snapshot.
- Negative book balance shown as is. Foreign currency is excluded and flagged.
- Staging uses sandboxes: `livemode` filter prevents test data in live figures.

## 12. Acceptance tests (Given / When / Then)

1. Given a lane with an annual $1,200 price, a quarterly $300 price and a monthly $100 price all active at month start, when `fin.mrr_at` runs, then MRR = 100.00 + 100.00 + 100.00. Given a $100.00 price with a 33.33% forever coupon, then the version row stores 66.67 and sums use that rounded value.
2. Given a 25% `forever` coupon and a `once` coupon on different subscriptions, then MRR reflects only the forever coupon.
3. Given a trialing subscription and a 100%-discounted active subscription, then neither adds MRR and the 100% one does not count as churned when it cancels.
4. Given a subscription active at Nov 1 00:00 EDT with MRR 100 that upgrades to 150 on Nov 12, when movements for November run, then expansion = 50, and the invariant holds.
5. Given a subscription that starts Nov 5 at 100 and cancels Nov 20, then new = 100 and churned = 100 for November; revenue churn % numerator includes it, denominator does not.
6. Given start MRR 1,000 and churned 50, then revenue churn % = 5.00; with start MRR 0 it is null.
7. Given GHL events with contact A subscribed Oct 20 and cancelled Nov 3, contact B subscribed and cancelled inside November, and contact C subscribed Nov 10, when November movements run, then start_count = 1, new_count = 2 (B, C), cancelled_count = 2 (A, B), end_count = 1 and customer churn % = 200.00 (cancelled ÷ start, not clamped, so customer churn can exceed 100%; same-month start + cancel counts as both). Given no `paid_subscriber_rule` in `lane_config`, then status = `pending_definition` and the dashboard card shows the pending label.
8a. Given a payout, a bill payment and a GHL cancellation dated Friday 20:00–23:59 ET, when the Saturday 06:00 `fin.weekly_cash` runs, then all are in that week's snapshot and `period_end` is Saturday 00:00 ET; a Saturday 00:30 ET event is not.
8. Given Friday 23:59:59 ET and Saturday 00:00:00 ET, then they fall in different business weeks, across a DST change week as well, and with session `timezone = 'UTC'`. Given `p_month = 2026-11-17` with session timezone UTC, then `fin.month_start` is 2026-11-01 04:00:00+00 and `fin.next_month_start` is 2026-12-01 05:00:00+00.
9. Given a bank account mapped to the Pub K Institute entity, then it appears under that entity in full and in none of the PKG totals; a shared account raises the `shared_bank_account` control.
10. Given an APK-class invoice, then it appears in no PKG AR figure and in `unmapped_entity` only if its class is unmapped.
11. Given a signed snapshot, when any role (including service) updates or deletes it, then the statement fails; a restatement creates version 2 with `restates_snapshot_id`.
12. Given a wrong `p_hash_seen`, or an AAL1 session, or a viewer, when sign-off is called, then it is denied and audited.
13. Given a user of another lane, when they query any `fin.*` table or view, then zero rows are returned (cross-lane denial for every table and view).
14. Given the subscriber views, then no column has a money type or a name matching amount/revenue/price (pgTAP column check).
15. Given a stale QBO sync, when `fin.weekly_cash` runs, then no snapshot is written and a notification event is emitted.
16. Given the synthetic Balance Sheet fixture, then the cash view matches to the cent, and the label/column is `book_balance`.
17. Given an assistant tool call, then figures equal query-layer output exactly (see `assistant.md`).

## 13. Open questions

Still-open decisions (designed around, not decided here):
- **D-3** GoHighLevel "paid subscriber" definition. Blocks customer churn %, paid-subscriber counts, and T-060. The rule is a `lane_config` value; the subscriber views return `pending_definition` until it exists.
- **D-8** Sophie's mapping values (QBO class and customer IDs, Stripe product IDs, GHL tags/products, bank-account owners), and whether Ask Pub K, Pub K Institute and Nichols Capital are classes in the PKG file or separate files (8.1). Needed before tie-out and before any entity-split figure is trusted; fixtures use synthetic ids.
- **D-14** Weekly cash report distribution (email via approvals vs in-portal only). Until decided the report is in-portal with PDF/CSV export; the email proposal step is optional.
- **D-15** Design sign-off for navigation. Pages above use the provisional shell.
- D-1, D-12, D-13 do not affect finance.

New questions for Robert/Saurabh/Sophie (defaults stated; none block building):
- Q-F1 P&L and aging accounting method (accrual vs cash). Default accrual, as `lane_config.finance.accounting_method`.
- Q-F2 Does `past_due` count as active for MRR and customer counts (default yes)? `unpaid` and `paused` are treated as not churned (default: MRR drops to 0 as contraction, resume = expansion, per the narrow D-9 "cancelled or ended" reading); the broad alternative (leaving the active set = churn, resume = new) also keeps the invariant. Also decide how trial endings without conversion are reported (default: not a movement).
- Q-F3 AP due ≤14 days: include overdue bills (default yes, shown as a sub-line)?
- Q-F4 GoHighLevel subscribers counted per distinct contact (default) or per contact × product? Interacts with D-3.
- Q-F5 Reconciliation status source: the QBO API may not expose it, so the default is Sophie entering the last-reconciled date per bank account (T-191). Confirm T-051/T-052 findings.
- Q-F6 Format of Sophie's weekly cash report, to define the tie-out reference fields and the weekly payload layout (known gap in plan-review §3).
- Q-F7 Historic data: GoHighLevel and Stripe history before the first sync (backfill depth) for the start-of-month snapshot of the first tie-out months.
- Q-F9 Default accepted Oct 24, 2026 (Saturday 06:00 ET for the week just ended); Saurabh is confirming with Sophie whether her manual report cuts off at Friday close or a bank cut-off.
- Q-F8 Non-USD or metered Stripe prices: confirmed none in PKG?

## 14. Sub-tasks and backlog changes

Refined: T-057, T-060, T-080, T-081, T-082 – T-089, T-091, T-092, T-094, T-095, T-097 (acceptance edits in `docs/backlog.md`).
New (all `status: proposed`): **T-190** Stripe subscription versions (MRR history) builder + backfill; **T-191** Reconciliation status table and entry function. Customer churn % moves from T-086 to T-087 (GoHighLevel source).

## 15. The controller's reports (Phase B13, Nov 27, 2026)

Asked by Saurabh on Nov 27, 2026: the three reports the finance controller publishes (cash report, aged AR report, invoices and received payments by week) shown in the Finance section. Decided the same day: computed live from the synced QuickBooks data (not an uploaded file); 4 weeks back; no sample layouts exist, so the layouts below are ours and may change when he sees them. Everything in §3 applies (figures from SQL, `laneId` everywhere, book balance wording, finance view and AAL2).

### 15.1 Tabs
`/[laneId]/finance` keeps today's page as **Overview**. A tab row (links, not client state) under the page header: Overview · Cash (T-302) · Receivables · Invoices & payments. Routes: `/finance/cash`, `/finance/receivables`, `/finance/weekly`. Each is behind the same module gate and guards as the Overview, has its own loading and error boundary, shows the connection note and the same states (`not_connected`, `no_data`, `mapping_missing`, `no_access`) with words that say what is needed, never a sample number. The period switcher (week / month / year) stays on the Overview only. On a phone the tables become stacked rows; the tab row scrolls sideways without moving the page.

### 15.2 Receivables: aged AR by customer (T-300)
- **Set of invoices:** exactly the open invoices `core.home_finance_detail` ages today (current connections, the lane's entities, not voided, not deleted, balance > 0, the same currency rule and exclusions). The bucket totals of this page equal the Overview's "Receivables aging" at the same instant.
- **Buckets:** by days past due against today's date in America/New_York: Current (not yet due, or no due date: say which rule the existing function uses and keep it), 1–30, 31–60, 61–90, 90+.
- **Rows:** one per customer (grouped by the QuickBooks customer id, shown by name; "Unknown customer" when no name is stored), ordered by total descending; columns: the five buckets, Total, number of open invoices. A totals row. A cap on rows with a line saying how many are not shown (never silent).
- **Detail:** the open invoices of a customer (invoice date, due date, days overdue, balance), oldest first, inside the row (expand; no customer id in an address). Capped per customer, said when cut. Invoice numbers are not stored and are not shown.
- **Check line:** "QuickBooks AR aging report, as of <date>: <total>" and the difference from the computed total, both from SQL, only when the cached `ar_aging_summary` holds a readable total for the lane's current connection; otherwise the line says the report total is not available and why (withheld, not cached, older than the data). Credit memos and unapplied credits are not synced, so a difference is expected for customers with credits: the page says so.
- **SQL:** one or two `core.*` functions, SECURITY INVOKER, `search_path = ''`, read-only, granted like `core.home_finance_detail`; no new table. As built (Nov 27, 2026): `core.finance_receivables`, `core.finance_weekly`, `core.finance_week_detail` are SECURITY INVOKER; two small SECURITY DEFINER functions, each returning one value and nothing without the finance view at AAL2: `core.finance_report_weeks(p_lane)` (the configured number of weeks, an integer; `lane_config` is readable only with the `config` view, which a finance-only reader does not have) and `core.finance_ar_total_readable(p_lane)` (one boolean: whether QuickBooks' AR total may be shown; `fin.normalize_runs` is readable only with the `health` view). Every function sets `search_path = ''` with schema-qualified names (what `050_catalog.test.sql` enforces; the older wording in §3 about `pg_catalog, fin, core` is superseded by that test). **Check line and payroll (security review M-1):** the QuickBooks total and the difference are shown only when the latest normalize run of every current connection dropped no invoice for a payroll, employee or excluded-entity reason; otherwise, and for runs from before that count existed, the line says the total is withheld. With several current QuickBooks files the comparison is not offered. pgTAP: figures to the cent on synthetic rows, equality with `home_finance_detail`, AAL1 and no-finance-view answers, cross-lane denial, a disconnected connection is not counted.

### 15.3 Invoices and received payments by week (T-301)
- **Weeks:** business weeks Saturday to Friday in America/New_York (rule 11). Rows: the current week to date, then the N completed weeks before it, newest first; N = `lane_config.finance.reports.weeks` (integer 1 to 13, default 4).
- **Invoiced:** invoices by invoice date: count and the sum of `total`, not voided, not deleted, same connections and entities as §15.2.
- **Received:** payments by the QuickBooks payment date: count of payments (one per payment, whatever the number of invoice allocations stored for it) and the sum of the amounts of all its rows (allocated and unapplied), not voided, not deleted. How `paid_at` was written by the normalizer (date at which instant) decides the bucketing expression: read it, and test a Friday and a Saturday payment.
- **Shown:** a grouped bar chart (Recharts; two bars per week; the table below carries the same figures, so the chart is decoration for a screen reader) and a table: week (start – end), invoices (count, amount), payments (count, amount). Choosing a week (`?week=YYYY-MM-DD`, a Saturday inside the shown range, anything else = none) lists its invoices (customer, date, total, open balance) and its payments (customer, date, amount), capped and said when cut.
- **Not included, said on the page:** sales receipts, credit memos and refunds are not synced; payroll is excluded.
- **SQL:** as §15.2; the week boundaries are computed in SQL from the business date, not in the browser.

### 15.4 Cash report (T-302)
- **Columns:** today, then the end (Friday) of each of the N completed business weeks, newest first. **Rows:** each bank account of the lane's current QuickBooks connection (as "Cash by account" lists them, with the shared-account flag), a total row. Each cell: the book balance and, under it, the change from the next older column. "Book balance" in the heading; the "as of" of each column.
- **Today's column:** the stored current balance (as the Overview).
- **Past columns:** QuickBooks has no balance history on the account record. The reports job asks for the Balance Sheet at each week-end date and keeps ONLY the rows whose account id is one of the lane's bank accounts (matched on the account id; no label matching), dropping every other row and every total before anything is stored or logged. Stored in a new table with `lane_id`, the connection, the account, the date, the balance (`numeric(18,2)`), `as_of`, RLS (AAL2, finance view, allowed lanes) and pgTAP including a cross-lane denial test; written only by the job's service function. Read again every night for the shown weeks, because a back-dated entry changes a past book balance.
- **D-27 is not changed:** `balance_sheet` and `cash_flow` stay out of `finance.reports.kinds` and out of `fin.report_cache`. The security review of T-302 must confirm that bank-account rows alone reveal no payroll figure, and that a payroll or excluded account can never be among the kept rows.
- **Not in this version:** money in and money out per week (transfers, sales receipts and payroll are not synced, so they would not add up to the change in balance). The page says the change is the difference of two book balances.
- **As built (T-302, Nov 27, 2026), where it differs from the lines above:**
  - **Off by default.** `lane_config.finance.reports.cash_history` (boolean, default false). Off: the job asks QuickBooks for no Balance Sheet and removes the connection's stored rows; `core.finance_cash` returns the today column only (`history_enabled` false) and the page says the weekly history is not switched on. Reason (security review M-1): a bank account used only for payroll, or to pay one person, is a Bank-type account and passes every filter unless its name matches the payroll pattern or its id is on `finance.payroll.account_ids`; its week-to-week change is then the payroll run. A person looks at the account list before a lane is switched on, and again whenever `entities.bank_accounts` changes.
  - **Names.** Table `fin.cash_book_balances` (never "bank balance" in a name, §3; a pgTAP test enforces it). Service functions `core.fin_cash_accounts`, `core.fin_cash_account_ids`, `core.fin_cash_book_balances_put`, `core.fin_cash_book_balances_purge`; reader `core.finance_cash(lane, weeks)`; one SECURITY DEFINER `core.fin_cash_history_enabled(lane)` (one boolean, false without the finance view at AAL2); `core.business_week_start(date)` (immutable, tested on fixed dates shared with the TypeScript tests).
  - **Accounts read and stored:** exactly the accounts "Cash by account" lists (bank, active, not deleted, mapped to the lane's own entity), not every bank account of a shared file.
  - **A row is kept** only when its account id is in that set, it is a leaf data row with exactly two cells, and the id appears nowhere else in the report. A parent account with sub-accounts, and an account QuickBooks leaves out of the report (zero balance, opened later), store nothing: the cell says not available and that column has no total. No zero is invented; the page says what a missing balance can mean.
  - **One call per date** replaces that date's rows for the connection (an empty read clears the date). Retention 26 weeks, run at the start of every reports run; rows of a disconnected connection are removed then.
  - **Failures:** a permanent failure of the cash read (unexpected report shape, a refused write) is logged (`qbo.cash_history.not_stored`: step, date, error kind) and does not fail the reports run; a transient one fails the run so it is retried.
  - **Unverified against Intuit:** `GET /reports/BalanceSheet?start_date=D&end_date=D&accounting_method=…` giving the balance as of D, the two-cell row shape, whether zero-balance accounts are left out, how a parent account appears. Only synthetic fakes exist (H-089).

## 16. Matching QuickBooks, Dec 2026 (T-331 item 2, T-333, T-334, T-336)

Status: proposed (planner, Dec 1, 2026). Written for the approved tasks T-331, T-333, T-334 and T-336, after the diagnosis T-329. The mechanisms and file references are in `.agent/notes/T-329.md` and `docs/plan-review.md` ("T-329: Finance page (PKG) versus QuickBooks"); they are not repeated here. Decisions used: D-88 (one key, `finance.accounting_method`; the default value stays accrual until the finance controller chooses), D-89 (payroll stays out, no payroll line), D-91 (QuickBooks' A/R account balance on the Overview, withheld when invoices were dropped), D-92 (a "Last month" period). T-330 (processing) and T-332 (one true as-of time) are separate tasks; where they touch the same functions this section says so.

Everything in §3 applies. In particular: no PKG id, account name or amount in code, tests or this text; every figure from SQL; the `fin` schema is not exposed over the API (H-026: exposed schemas are `public`, `graphql_public`, `core`, `audit`), so a finance reader sees `fin.*` only through the `core.*` functions below, and a figure a function withholds is really withheld.

### 16.1 T-331 item 2: bank accounts left out on purpose

**Today.** `core.home_finance` counts as `cash_unmapped` every bank-type account (`fin.accounts.is_bank`), active, not deleted, on a current connection, that has no entry in `lane_config` `entities.bank_accounts` (`supabase/core/supabase/migrations/20261123100000_finance_current_connections.sql`, the `bank`/`mapped` CTEs, `owners = 0`). `core.finance_cash` and the job's `core.fin_cash_accounts` (`20261208100000_finance_cash_report.sql`) list only MAPPED accounts and return no unmapped count, so they do not change. Once H-098 removes the two dead accounts from the mapping, they would count as unmapped.

**Config key.** In `packages/core/src/lane-config/index.ts`, the `entities` strict object gains:
- `bank_accounts_left_out: z.array(z.string().regex(/^\d{1,20}$/)).max(200).default([])`: QuickBooks account ids of bank-type accounts that are deliberately not cash accounts of this company (payment processors, clearing accounts, closed accounts). Ids only; no free text (a note field would put company text in config for no figure).
- A `.refine` on `entities`: no id may be both in `bank_accounts_left_out` and in `bank_accounts` (message "an account is either mapped or left out", path `["bank_accounts_left_out"]`).
- Nothing else changes. A stored config without the key parses exactly as today.

**SQL (one migration).**
- `core.home_finance_context(p_lane)` (SECURITY DEFINER, reads `lane_config`): one more output column at the end, `bank_accounts_left_out jsonb` (the array when `jsonb_typeof = 'array'`, else `'[]'`). Return type changes: `drop function` then `create function`, same grants, same AAL2 + finance-view gate (`allowed = false` and `'[]'` for anyone else). Every caller reads it with `select * into c`, so adding a column at the end changes no caller.
- `core.home_finance(p_lane)` (SECURITY INVOKER): return type gains three columns at the end, so `drop function` / `create function` with the same grants:
  - `cash_left_out integer`: bank-type, active, not deleted accounts on a current connection with no mapping entry (`owners = 0`) whose `source_id` is in `c.bank_accounts_left_out`.
  - `cash_left_out_names jsonb`: their `fin.accounts.name`, sorted by name then id, at most 20 (the count says how many in all).
  - `cash_unmapped_names jsonb`: the names of the accounts still counted in `cash_unmapped`, same order and cap.
  - `cash_unmapped` now counts `owners = 0 AND source_id not in the left-out list`. A left-out id that is also mapped (the schema forbids it; an old config might hold it) counts as mapped. A left-out id that is not an active, not deleted bank-type account is ignored. Payroll accounts are tombstoned (`deleted`) in `fin.accounts` and so never appear in either list.
  - All three are 0 / `'[]'` in every state other than `ok` and for `no_access`.
- Names go to the same readers who already see "Cash by account" (finance view, AAL2). Returning names adds nothing a finance reader could not already see on the Controls panel's account list; no name is logged or given to a model.

**Who calls these functions without a person on the page.** Nobody: `core.home_finance` is called only by `apps/web/lib/home-finance.ts` (`loadHomeFinance`), with the person's own session (the context returns `allowed = false` to a service-role call, which has no AAL2 claim). No Inngest job calls it. The reports job calls only `core.fin_cash_account_ids`, which is unchanged. So the SQL part need not run before the merge; it is still run before the merge in the combined part of §16.6, because it is safe with the app that is live.

**Page.**
- "Cash by account" (`apps/web/components/finance-page.tsx`, `CashSection`): under the bank-feed note, two lines when non-zero: "{N} bank account(s) left out on purpose: {names}." and "{N} bank account(s) not mapped to a company: {names}. They are not listed or counted in cash." (names joined with commas, "and {k} more" past 20).
- Controls (`apps/web/lib/finance-page.ts`, `controlRows`): input gains `leftOutBankAccounts: number` and `leftOutNames: string[]`, `unmappedNames: string[]`. The row `unmapped_bank_accounts` keeps its rule (warn when > 0) and its text becomes "{N} accounts: {names}"; a new row `left_out_bank_accounts`, label "Left out of cash on purpose", status `ok`, text the names or "None", placed after `cash_accounts_counted`. (Phase 2 moves these rows under the Data health line, §17.)
- Cards (`financeCards` in `apps/web/lib/home-finance.ts`): the cash flag "Excludes N unmapped accounts" uses `cash_unmapped` as today, so it no longer counts left-out accounts. No card mentions left-out accounts.
- `toHomeFinance` reads the three new columns tolerantly (`count()` / an array of strings, else `0` / `[]`), so the new app works against the old SQL (left-out accounts then still read as unmapped, as today).
- No zero-balance account is hidden by code: a real account can sit at zero. The dead accounts leave the list through config (H-098), not a rule.

**Group money sum** (`apps/web/lib/group-money-sum.ts`): unchanged code. Its cash caveat is `v.cash.unmapped > 0`, which now excludes left-out accounts, so deliberate exclusions no longer withhold the sum. The group Home card shows the same flag as the company card.

**Deploy order.** (1) The app with the new schema is deployed first, or at the same time as the SQL; (2) the SQL part (in the combined part of §16.6); (3) ONLY after the deploy, a config part writes `entities.bank_accounts_left_out` (human step H-099). Reason for (3): `reportSettings` in `packages/connectors/src/vault/lane-config.ts` parses `entities` with the strict schema; an older deployment would read a config holding the new key as malformed and the nightly reports job would fail for the lane.

**Tests.** Unit: schema default `[]`, digits only, max 200, the mapped-and-left-out refusal; `createLaneConfigReader().reportSettings` accepts a config holding the key (the deploy guard); `toHomeFinance` with and without the new columns; `controlRows` rows and order; `sumShown` cash with left-out accounts and no unmapped is summed. pgTAP (`supabase/core/supabase/tests/`): mapped, left out and unmapped counted apart; left-out names and unmapped names in order and capped at 20 with the full count; a left-out id that is inactive, deleted, not a bank account, or also mapped; a config without the key gives today's numbers; AAL1 and a reader without the finance view get `no_access` with empty lists; **cross-lane denial**: a member of lane B calling `core.home_finance('A')` gets `no_access` and no name. Component: the two lines of "Cash by account".

### 16.2 T-333: Cash / Accrual toggle

**The one key (D-88).** `finance.accounting_method` (`accrual` | `cash`, default `accrual`) is the default basis. No new key. Its value stays `accrual` until the finance controller chooses (H-100); changing it later is a config part with no code.

**What the nightly job fetches** (`planReports` in `packages/connectors/src/quickbooks/reports.ts`). Every `pnl` window is requested twice, once with `accounting_method=Accrual` and once with `Cash`, in the same run, with the same payroll policy object (one Account query per run, as today). `params.method` is `accrual` or `cash`, so the two land in different `fin.report_cache` rows (the key is `(lane_id, connection_id, report, params_hash, as_of)` and `params_hash` is computed from `params`). `ReportSettings.method` stays: it decides only the Balance Sheet of the cash history (bank book balances do not depend on the basis) and which basis Home shows. Aging summaries take no method and are fetched once.

Requests per night per connection (report requests only; plus the one Account query, plus up to 13 Balance Sheet requests when `cash_history` is on, unchanged):

| | `period = year_to_date` (default) | `trailing_12_months` |
|---|---|---|
| Today | 5: AR aging, AP aging, P&L year to date, week, month | 6: the same plus the trailing window |
| After T-333 | 8: two aging + 3 windows × 2 bases | 10 |
| After T-334 (last month refreshed, §16.3) | 10 | 12 |

(Fewer when windows share a start: a Saturday that is the 1st, or January 1.)

**How the reader chooses** (`core.finance_pnl_window`, `20261122100000_finance_page.sql`). Today it takes the newest row by `start_date` and `end_date` whatever the method. It is replaced by a 7-argument version and the 6-argument one is dropped in the same migration:
`core.finance_pnl_window(p_lane text, p_start date, p_end_from date, p_end_to date, p_mapping_mode text, p_connections uuid[], p_method text)`:
- `p_method` must be `accrual` or `cash` (else error 22023). Rows are filtered by `r.params ->> 'method' = p_method` and `not (r.params ? 'columns')` (the column-split reports of §17 never reach this reader).
- `pnl_method` returned = the basis QuickBooks states: `lower(rep.payload #>> '{Header,ReportBasis}')` when it is `accrual` or `cash`, else null. New column `pnl_basis_requested text` = `rep.params ->> 'method'`. If the header states a basis different from the request (the connector already refuses this; old rows are checked again), reason `basis_mismatch` and no figure.
- The other reasons and the sums are as today, plus §16.3.

**Where the default comes from.** New `core.finance_default_basis(p_lane text) returns text`, SECURITY DEFINER, `search_path = ''`: `accrual` or `cash` from `lane_config` `finance.accounting_method` (`accrual` when absent or not one of the two), and NULL for a caller without the finance view at AAL2 (the pattern of `core.finance_report_weeks`). A finance reader cannot read `lane_config`; this hands out one word.

**Readers.**
- `core.finance_pnl(p_lane text, p_period text, p_basis text default null)`: the 2-argument function is dropped and this one created (PostgREST resolves a call with only `p_lane` and `p_period` to it, so the live app keeps working). `p_basis` null = the default; otherwise `accrual` or `cash`, else 22023. New output columns at the end: `basis text` (the basis asked for, after the default), `default_basis text`, `pnl_basis_requested text`, and the split sums of §16.3.
- `core.home_finance(p_lane)`: calls the window with `core.finance_default_basis(p_lane)`. Home, the group Home money row and the group Finance page therefore show the default basis only.

**The toggle** (company Finance page only). Links, not client state, beside the period links: "Accrual · Cash", the current one marked `aria-current`. Address key `basis`: `parseBasis(value)` in `apps/web/lib/finance-page.ts` accepts exactly the strings `cash` or `accrual` (a repeated key, an array or anything else = none, meaning the default). The link of the default basis omits the key. Period links keep `basis`; basis links keep `period`. The card says "{Cash|Accrual} basis, as stated by QuickBooks" from `pnl_method`; when the header states none: "Basis not stated by QuickBooks; {requested} was asked for". When the chosen basis is not cached yet: "The {basis} basis report is fetched nightly; it has not been read yet." The default is labelled "(default)" in the toggle. The group Finance page gets no toggle (D-99 default).

**Group sum.** Unchanged code (`sumShown`, condition 5): it compares `pnl.method`, which is now the stated basis; two companies on different bases give "Sum not shown: the accounting methods differ"; a company whose report states no basis gives "accounting method unknown for {Company}".

**Deploy order (write it into the PR).** (1) The SQL part (§16.6) in production BEFORE the merge: the merged job fetches the second basis that same night, and the OLD reader would then show whichever basis was fetched last; the merged page also calls `finance_pnl` with `p_basis`, which the old SQL lacks. The new SQL is safe with the live app (same default, same arguments). (2) Merge and deploy. (3) Any later change of `finance.accounting_method` is a config part at any time (the key exists).

**Security question for the review: can two bases give back the payroll amount?** The argument, to be checked by the reviewer against `projectReport`:
1. Within one report, a removed payroll row withholds every Summary above it and every computed-only total (Net Income, Gross Profit); `Header.TotalsWithheld = "true"`. No kept figure of that report includes the payroll amount.
2. Both bases are projected with the same policy (same run, same account list, same configured ids and name net), so a row removed in one basis is removed in the other when present.
3. A kept total in one basis includes only that basis's figures. If the payroll account has no activity in one basis, QuickBooks omits its row, nothing is removed, the totals are kept, and they contain a payroll figure of zero for that basis: nothing to recover.
4. Accrual payroll minus cash payroll equals the change in accrued payroll liabilities. Those live in payroll-liability accounts, which are payroll subtypes (tombstoned, absent from `fin.accounts`), and the Balance Sheet and Cash Flow are not cached (D-27). So the difference between the bases gives the payroll amount only to someone who already knows one of them.
5. The reader never shows a report total: it sums Data rows (rule 7). `fin.report_cache` is not reachable over the API.
Conclusion: no extra withholding is needed while D-27 keeps `balance_sheet` and `cash_flow` out and payroll-liability accounts are classified as payroll. The review must confirm points 2 and 4 and record it in `docs/plan-review.md`. Two things that would break it, to be listed in the PR: enabling `balance_sheet` or `cash_flow` (D-27 option A), and a payroll-liability account that escapes the classification (its balance is then in `fin.accounts` already today; the bases add nothing to that exposure). A test pins point 1 and 2: a fixture with a payroll row in both bases; in each projected payload no kept Summary lies above the removed row and no computed-only total remains.

**Fakes and tests.** The QuickBooks fake returns a DIFFERENT synthetic P&L per `accounting_method` with the matching `ReportBasis` (today it returns the same accrual report for any basis). Unit: `planReports` makes both bases per window and the counts of the table above; `parseBasis`; link building keeps both keys; the card's basis words. pgTAP: two cached rows for one window with different methods, fetched in either order, each returned only when asked; `p_basis` null follows `finance.accounting_method` (`cash` config returns the cash row); an invalid `p_basis` raises 22023; a header with no basis gives `pnl_method` null and `pnl_basis_requested`; a header basis that differs gives `basis_mismatch`; `core.finance_default_basis` is null at AAL1, without the finance view and for another lane (**cross-lane denial**); `core.finance_pnl` and `core.home_finance` for another lane return `no_access` (**cross-lane denial**). Playwright (desktop and 375 px): the toggle changes the card and the address, keeps the period, works without JavaScript (links), and Home shows the default.

### 16.3 T-334: sums, labels and periods

**Periods.** `PERIOD_KEYS` in `apps/web/lib/finance-page.ts` and `PERIODS` in `packages/ui/src/lib/periods.ts` become `week`, `mtd`, `last_month`, `ytd` (labels "This week (Sat–Fri)", "Month to date", "Last month", "Year to date"). `core.finance_pnl` accepts `last_month`: window start = the first day of the previous month (New York), `p_end_from = p_end_to =` its last day; `window_end` returned is that last day, not today. The other periods are unchanged. The group Finance page gets the same four links (it uses `PERIODS`).

**Fetching last month (D-92).** New key `finance.reports.last_month_refresh_days`: `z.int().min(0).max(28).default(10)`. `planReports` adds one `pnl` window per basis with `start_date` = first day of last month and `end_date` = its last day when today's New York day of the month is at most that number. After those days the job still fetches it once when the cache holds no row for that window and basis (new `ReportCacheStore.has(laneId, conn, report, params)`: one select by connection, report and params; service role), so a deploy or a failed night after the window still fills it. Why 10: a small company's month-end entries (bills, journal entries, accruals dated in the old month) are mostly entered in the first business week; 10 calendar days cover at least six business days. After that the cached figure keeps its own read time on the card ("Read Dec 10, 2:04 AM ET"), so a later back-dated entry is visible as "read before". The number is config, not code (D-98).

**What "Income" and "Expenses" contain.** The sums do not change (Income = groups `Income` + `OtherIncome`; Expenses = `COGS` + `Expenses` + `OtherExpenses`, as in `finance_pnl_window`); the words do. The card line becomes: "Income incl. other income {x} · Expenses incl. cost of goods sold and other expenses {y}" on the Finance page, Home's finance card and the group pages (one constant in `apps/web/lib/home-finance.ts`). `finance_pnl_window` (and so `finance_pnl`) also returns the five group sums `pnl_income_only`, `pnl_other_income`, `pnl_cogs`, `pnl_expenses_only`, `pnl_other_expenses` (each `numeric(18,2)`, 0 when the group has no row), so §17 can show them as QuickBooks splits them. No split is drawn on the card in T-334.

**Parent accounts with their own postings.** Facts: the projection flattens sections; a section header is a row of type `Header` with the section's `level`; Data rows inherit `group`, Header rows of nested sections have none; the reader sums `Data` rows only. Production's November report had no Header row with a figure (H-096 query 4), and how QuickBooks shows a parent account's own postings is unverified (H-035). The safe rule, in `finance_pnl_window`:
- A Header row "carries a figure" when `ColData[1].value` matches the figure pattern and is not zero. Header rows with an empty or zero figure are ignored, as today.
- Its group is the `group` of the nearest preceding row at level 0 that has one (rows numbered `with ordinality`). Its extent is every following row with a greater `level`, up to the first row with a level less than or equal to its own. Its closing Summary is that first row if it is a `Summary` at the same level.
- The figure is added ONCE to its group's sum only when (a) its account id (`ColData[0].id`) is on no Data row of the report, and (b) its closing Summary exists and equals the header figure plus every Data figure and every other figure-carrying Header figure inside its extent. (b) is QuickBooks' own total proving that the header figure is the parent's own postings, not a repeated total.
- When a Header carries a figure and (a) or (b) fails (including a Summary withheld because a payroll row was removed below it), the reader returns reason `parent_figure_unverified` and no figure (fail closed; page text "The report has a parent account figure that could not be checked against QuickBooks' total"). A payroll section is already removed whole by the connector, so no payroll header is ever summed.
- Fixture tests (pgTAP, synthetic): a header with a figure plus sub-account rows and a matching Summary (added once); the same with a Summary that does not tie (refused); a header figure equal to the whole section total (refused); an empty header (unchanged result); the header's id also on a Data row (not added; the Data row counts); a withheld Summary (refused); two levels of nesting. The connector fake gains a P&L with a figure-carrying parent header. H-035 gains one line: how a parent account's own postings appear in the sandbox P&L; if QuickBooks puts them on a Data row, the rule never fires and nothing changes.

**Tests.** Unit: `parsePeriod` with `last_month`; `planReports` adds last month on day 1 to 10 and not on day 11 unless `has` is false; month and year boundaries (January gives December of the previous year) and DST months; the labels. pgTAP: `last_month` window and exact end date; the five split sums add up to income and expenses; the parent rule fixtures; **cross-lane denial** for `core.finance_pnl` with `last_month`. Playwright: the "Last month" link.

### 16.4 T-336: receivables beside QuickBooks' A/R account; dropped invoices counted

**(a) Invoices dropped at sync for a payroll, employee or excluded-person reason.**
- **Connector part (ships in this PR).** `exclusionReason` (`packages/connectors/src/quickbooks/entities.ts`) already returns `payroll`, `employee` or `entity`. `projectTombstone(entity, raw, reason)` gains the reason and stores payload `{ Id, Excluded: reason }`: the Id and one of three words, nothing else (no amount, no name, no reference). `project` in `sync.ts` passes `exclusionReason(...)`. A real CDC deletion (`projectDeleted`) stays `{ Id }`. The raw upsert already lets a deletion replace a record (`20261102080000_raw_source_records.sql`). The builder checks that no raw-record guard refuses the extra key and adds a unit test that the tombstone holds exactly those two keys. Logs keep counts only (`excluded_objects`).
- **Normalizer part (BLOCKED).** In `core.fin_qbo_normalize`, the `q_eff.why` case: `when r.deleted then case when r.payload ->> 'Excluded' in ('payroll', 'employee', 'entity') then r.payload ->> 'Excluded' else 'deleted' end`. Every later step tests only `why is not null`, so ledger behaviour is unchanged; the counts move (`dead_deleted` drops them, `dead_payroll`/`dead_entity` and a new `dead_employee` gain them) and `dead_invoices_sensitive` now counts them. The run's counts gain `exclusion_marks: true`. `core.finance_ar_total_readable` then also requires `counts ? 'exclusion_marks'` in the latest run of every current connection (a run of an older normalizer reads as "not readable": fail closed). **The normalizer currently times out in production; its performance fix is a separate task waiting for H-097's measurements. Any change to `core.fin_qbo_normalize` in T-336 ships in the same migration and the same production part as that fix (and T-332's normalizer change, if built by then), never alone.** pgTAP: a marked Invoice tombstone counts in `dead_invoices_sensitive` and makes `finance_ar_total_readable` false; an unmarked deletion does not; a run without `exclusion_marks` is not readable; cross-lane denial for `finance_ar_total_readable`.
- **Older tombstones.** Records excluded before the connector part carry no marker and keep counting as deleted until they are projected again. A full QuickBooks reload of the connection after the deploy re-marks them (human step H-101, with a read-only check of how many Invoice tombstones carry a marker). Until the normalizer part ships, the Receivables check line keeps today's rule; H-096 query 3 found no invoice dropped by a rule in production.

**(b) The Overview line (D-91).**
- **SQL.** `core.finance_overview(p_lane)` (SECURITY INVOKER) gains four columns at the end (drop and create, same grants): `ar_account_balance numeric(18,2)`, `ar_account_difference numeric(18,2)` (= `ar_total` minus `ar_account_balance`), `ar_account_as_of timestamptz` (the processing time the balances were stored at; T-332 replaces it with the read time), `ar_account_reason text`. The balance is the sum of `fin.accounts.current_balance` over accounts with `type = 'Accounts Receivable'`, active, not deleted, on the current connection. Reasons, first match wins: `several_connections` (more than one current QuickBooks connection), `not_one_company` (mapping mode `file_class`: the A/R account covers every class of the file), `withheld` (`core.finance_ar_total_readable(p_lane)` is false: invoices were dropped for a payroll, employee or excluded-person reason, so the difference would show their balance; the same rule as the Receivables tab's check line), `no_ar_account`, `unreadable` (a null balance). With a reason, the three figures are null.
- **Who sees it.** The finance view at AAL2, through this function only (`fin` is not exposed). The group Finance page shows it per company on that company's card; it is never added across companies.
- **Page.** The AR card (`ArCard` in `apps/web/components/finance-page.tsx`) receives `laneName`. Footer, in order: "{Company} invoices only" (from the lane record, `loadLane(...).name`, never a literal); "QuickBooks A/R account balance {balance} · Difference {difference}" when there is no reason, else "QuickBooks A/R account balance: {reason text}" ("withheld because some invoices are not stored for privacy reasons", "not comparable: the company file has several companies", "not available"); the as-of line; the existing flags. The words "All open invoices; equals the receivables aging total" move to the Receivables aging total row. The Receivables tab is unchanged.
- **Tests.** pgTAP: balance and difference to the cent on synthetic rows; each reason; inactive or deleted A/R accounts not counted; a disconnected connection's account not counted; AAL1 and no-finance-view get `no_access`; **cross-lane denial**. Unit: the footer lines per reason and the company name from the lane. Playwright: the line on the Overview at desktop and 375 px.

### 16.5 One PR: build order

1. Config schema: `entities.bank_accounts_left_out`, `finance.reports.last_month_refresh_days`; reader test (`reportSettings` accepts both).
2. Migration A (T-331): `home_finance_context`, `home_finance`.
3. Migration B (T-333, T-334): `finance_default_basis`; `finance_pnl_window` (7 arguments; method filter; header basis; `columns` guard; split sums; parent rule); `finance_pnl` (3 arguments, `last_month`); `home_finance` again (default basis; it must carry migration A's change).
4. Migration C (T-336 b): `finance_overview`.
5. pgTAP for 2 to 4 (`pnpm test:db`; use `--no-reset` if live connections exist locally).
6. Connector: `planReports` (both bases, last month, `has`), the fake per basis, the tombstone marker (T-336 a, connector part).
7. Web: `parseBasis`, periods, labels, the AR footer, the left-out lines and control rows. `apps/web/tests/navigation-levels.test.ts` must still give 2 levels for Finance (no new read: the basis, the default and the A/R line come in existing reads).
8. Production part files (gitignored `supabase/core/bootstrap/manual-migrations/`): one precheck, one part (migrations A, B, C in order, one transaction, refuses a second run), one check, proven locally in a rolled-back transaction.
9. Full security and code review (SQL, data access, connector).
T-336 (a) normalizer part is NOT in this PR (blocked; see 16.4).

### 16.6 Production parts and their order

| Part | Holds | When |
|---|---|---|
| SQL part for this PR (H-102) | migrations A, B, C | BEFORE the merge (required by T-333; safe with the live app) |
| Config: left-out accounts (H-099) | new `lane_config` version with `entities.bank_accounts_left_out` = the ids Saurabh names | AFTER the deploy (the strict schema) |
| Full QuickBooks reload (H-101) | re-marks old exclusion tombstones | after the deploy |
| Config: default basis (H-100) | `finance.accounting_method` = the controller's choice | any time; only when he chooses |
| Normalizer part (later) | T-336 a normalizer, with the performance fix | its own part, before that PR's merge |

## 17. Overview tab, redesigned (phase 2 of T-329)

Status: proposed (planner, Dec 1, 2026). From Saurabh's phase 2 text (quoted in `docs/backlog.md`, T-329). Builds on §16. Tasks T-338 to T-344, decisions D-93 to D-99.

### 17.1 Rules that bind the design
- Every figure from the synced QuickBooks data via SQL; nothing written by AI (rule 7). The page formats only.
- Every figure carries its as-of time; every P&L figure also its basis, as stated by QuickBooks (§16.2).
- Nothing disagrees with its own tab: receivables figures come from the same invoice set as the Receivables tab; cash from the same accounts and stored balances as the Cash tab; invoiced amounts from the same rows as Invoices & payments.
- Payroll stays out. There is NO payroll line (D-89). Where the phase 2 text says "payroll on its own line", this is not built: one line would show every finance reader the total payroll of a period, and with a short period or few people a pay run or one person's pay (rule 13, D-25). Every P&L figure that had payroll rows removed says "before payroll".
- No company-specific code. Income streams, other balances and every account choice come from `lane_config`.
- Synthetic data only in tests and fixtures; no real amount, account name or QuickBooks id anywhere in code, tests or docs.

### 17.2 What exists to build from (read Dec 1, 2026)
- Synced objects (`QBO_SYNC_ENTITIES`, `entities.ts`): Account, Class, Customer, Vendor, Invoice, Payment, Bill, BillPayment, Purchase, Deposit, JournalEntry (plus CompanyInfo, Preferences). Not synced: SalesReceipt, CreditMemo, RefundReceipt, VendorCredit, Item, Employee, Transfer.
- Tables: `fin.accounts` (name, type, subtype, `current_balance`, no parent column), `fin.invoices`, `fin.payments`, `fin.bills` (vendor name, due date, balance), `fin.transactions` (with `is_uncategorized`), `fin.report_cache`, `fin.cash_book_balances` (only when `cash_history` is on).
- Reports fetched: P&L per window (§16.2, §16.3), AgedReceivables and AgedPayables summaries. Not fetched: Balance Sheet and Cash Flow (D-27), any column-split report (today's reader refuses them: `report_has_columns`).

### 17.3 Each item of the list: verdict

| Item | Verdict | Source |
|---|---|---|
| Remove Subscriptions panel | Done by removal | Stripe and GoHighLevel are not connected (H-006, H-007) |
| Remove Reports list | Done by removal | `finance_overview.reports` stays in SQL for now, not drawn |
| Controls panel → one "Data health" line plus links | Existing data | §17.6 |
| Keep four KPI cards, Receivables aging, Cash by account | Existing | unchanged reads |
| Income by stream (selected period) | Existing report + new config | P&L Data rows mapped to streams by `finance.income_streams` (§17.5) |
| — subscriptions by product | Not built as written | Only if income is booked to separate accounts per product (then it is just streams). Products are QuickBooks Items, not synced; a "Sales by Product/Service" report would be a new fetch: D-93 |
| — "Stripe sales" | Existing report + config | The QuickBooks income account(s) the card sales post to, named by config and labelled "per QuickBooks". Not Stripe data (rule 8; Stripe is not connected) |
| P&L detail by category, with prior period | Existing report + NEW report fetch | Category sums and accounts from the cached P&L; the prior period needs one more P&L request per window and basis (§17.4) |
| Payroll on its own line | NOT built | D-89 |
| Monthly trend, income / expenses / net | NEW report fetch | ProfitAndLoss with `summarize_column_by=Month` (§17.4) |
| Payables aging (Receivables-aging layout) | Existing data | `fin.bills`; no QuickBooks check line (no dropped-bill count exists; vendor credits not synced) |
| Top 5 customers | Existing data | By invoices issued in the period, `fin.invoices` (the Invoices & payments rows); sales receipts not synced, said on the card. Income by customer would be a new report: D-94 |
| Top 5 expense categories | Existing report | Largest expense-side account rows of the cached P&L (payroll removed) |
| Collections watch list | Existing data | Same open-invoice set as the Receivables tab |
| Delta on Net income | NEW report fetch | The prior-period P&L of §17.4 |
| Delta on Cash | Existing data, only when `cash_history` is on | Today vs the last completed Friday in `fin.cash_book_balances` (the Cash tab's own figures) |
| Delta on AR and on Bills due in 14 days | NOT built | No history of either figure exists; QuickBooks' own aging reports use other definitions and would disagree with the card. D-96 |
| "Other balances" card | Existing data + new config | `fin.accounts.current_balance` of accounts named in `finance.other_balances`; ties to QuickBooks' account balance. Hidden when the list is empty |
| Data health counts | Existing data, partly | Listed in §17.6. Bank feeds needing reconnection: NOT available (Intuit does not expose bank-feed state). Reconciliation: no source. Not shown |

### 17.4 New report requests

All through `packages/connectors/src/quickbooks/reports.ts`, both bases, same payroll projection.
- **Prior period** of each P&L window (D-95 default: the same number of days just before): week → the previous Saturday to the same weekday; month to date → the first of last month to the same day of the month (or its last day); last month → the month before it; year to date → January 1 of last year to the same date. One request per window per basis: 8 more requests per night. Readers match these windows by exact start and end date.
- **Monthly trend:** `ProfitAndLoss` with `start_date` = the first day of the month 11 months back, `end_date` = today, `summarize_column_by=Month`, `accounting_method` per basis. `params.columns = "month"` (so every other reader, which now filters `not (params ? 'columns')`, never reads it; that filter ships in §16.2's SQL, BEFORE the job fetches a column report). The projection keeps each column's start and end date from `Columns.Column[].MetaData` (`StartDate`, `EndDate`, dates only; unverified shape, added to H-035) as `Columns.Column[].StartDate/EndDate`; the "Total" column is ignored. Withholding works per row, so every Summary above a removed payroll row is withheld in every month. 2 requests per night.
- Totals per night with the defaults: about 20 report requests (10 after §16 plus 8 prior plus 2 trend), far under Intuit's per-company limits.

### 17.5 SQL (all SECURITY INVOKER unless named, `search_path = ''`, read-only, gate and states of `core.home_finance_detail`; the definer helpers return nothing without the finance view at AAL2)

- `core.finance_income_streams(p_lane) returns jsonb` (DEFINER): `finance.income_streams` as `[{name, account_ids}]`. Config schema: `income_streams: z.array(z.strictObject({ name: z.string().min(1).max(40).regex(no 5-digit run), qbo_account_ids: z.array(z.string().regex(/^\d{1,20}$/)).min(1).max(50) })).max(12).default([])`; an account id in two streams is refused.
- `core.finance_other_balances(p_lane) returns jsonb` (DEFINER): `finance.other_balances` as `[{label, qbo_account_id}]`; schema: label 1 to 40 characters, id digits, at most 8.
- `core.finance_pnl_detail(p_lane text, p_period text, p_basis text default null)`: one row: `state`, `basis` (stated), `basis_requested`, `default_basis`, `window_start`, `window_end`, `reason`, `as_of`, `partial` (payroll removed), `prior_window_start`, `prior_window_end`, `prior_reason`, `prior_as_of`, `prior_partial`, `categories jsonb` (the five groups in QuickBooks' order Income, Cost of goods sold, Expenses, Other income, Other expenses: `{group, total, prior_total, accounts: [{name, total, prior_total}], accounts_more}`; accounts matched to the prior period by account id; at most 15 per group, the rest counted), `net`, `prior_net`, `net_change`, `streams jsonb` (`[{name, total, prior_total}]` in config order, then "Not in a stream" for income rows of no stream; a row belongs to the stream of its own account id, else of the nearest enclosing section Header whose id is in a stream), `streams_configured boolean`, `top_expenses jsonb` (5 largest rows of COGS, Expenses, Other expenses by amount: `{name, group, total}`). The sums use the same rules as `finance_pnl_window` (including §16.3); the totals of `categories` and `streams` equal the card's income and expenses exactly (tested).
- `core.finance_pnl_trend(p_lane text, p_basis text default null)`: `state`, `basis`, `reason` (`report_not_cached`, `columns_unreadable`, …), `as_of`, `partial`, `months jsonb` (`[{month_start, income, expenses, net, to_date}]`, oldest first, 12 entries; the current month `to_date = true`).
- `core.finance_book_detail(p_lane text, p_period text)`: `state`, `as_of`, `payables jsonb` (5 buckets as `aging`, by `coalesce(due_date, issue_date)` against today, own entity, not voided, not deleted, balance > 0, USD), `payables_total`, `payables_count`, `top_customers jsonb` (5: `{name, invoiced, invoices}` by issue date inside the period window, own entity, not voided, not deleted, USD; the same rows `core.finance_weekly` counts), `collections jsonb` (5 customers with the largest balance more than 30 days past due, from the open-invoice set of `core.finance_receivables`: `{name, over_30, oldest_days, invoices}`), `cash_prior jsonb` (when `core.fin_cash_history_enabled`: the total of the last completed Friday and the change from it, computed as `core.finance_cash` does; null otherwise), `other_balances jsonb` (`{label, balance}` per configured account that is active and not deleted on the current connection, else `{label, balance: null, reason}`), `uncategorized_count` (`fin.transactions` with `is_uncategorized`, not voided, not deleted, own entity, dated in the current month).
- pgTAP for each: figures to the cent on synthetic rows; equality with the tab each figure belongs to (`finance_receivables` buckets and collections, `finance_cash` change, `finance_weekly` invoiced sums, `finance_pnl` income and expenses); payroll rows never appear; config absent gives empty sections; AAL1, no finance view and **cross-lane denial** for every function.

### 17.6 The page

**Removed:** Subscriptions, Reports, Controls (its rows move under Data health).

**Data health line** (under the notices, above the cards): one line, "Data health: all checks pass" or "Data health: {n} to check: {first two in words}", then links "Connections" (Settings), "Cash", "Receivables", and a native `<details>` "Show checks" holding the rows of `controlRows` plus: left out of cash on purpose (§16.1), uncategorised transactions this month (count; "of the synced transaction types"), reports not read yet for the chosen period and basis, weekly cash history off. Said once inside the details: "Bank-feed connection health and reconciliation are not available from QuickBooks."

**KPI cards:** as today plus one delta line each where it exists: Net income "{+/-change} vs {prior window}" (both before payroll when either is); Cash "{+/-change} since {Friday}" only when the history is on and complete; AR and Bills: no delta line.

**Desktop order:** header (period links, basis links) → tabs → notices → Data health → four cards in one row → Income by stream | P&L by category (two columns) → Monthly trend (full width; Recharts bars for income and expenses with a net line, and the same figures in a table under it) → Receivables aging | Payables aging → Top 5 customers | Top 5 expense categories → Collections watch list | Cash by account with Other balances under it.
**375 px phone order** (one DOM, CSS `order`): header → tabs → notices → Data health → cards (one column) → Collections → Receivables aging → Cash by account → Other balances → P&L by category → Income by stream → Trend (table first, chart below and scrollable sideways) → Payables aging → Top 5 customers → Top 5 expense categories.

**Read levels.** Today: 7 reads in 2 levels (`navigation-levels.test.ts`). After: the three new reads (`finance_pnl_detail`, `finance_pnl_trend`, `finance_book_detail`) start in the same `Promise.all` as the four existing ones: 10 reads in 2 levels; the test is edited visibly to pin 10 reads and 2 levels. Each section has its own error boundary; one failing read empties only its sections. Measured with `SERVER_TIMING=1` before and after; numbers in the PR.

**States.** Not connected, mapping missing, no data, no access: as today, every section. Behind: the page notice (T-330) and each processed-data section's flag; P&L sections are not "behind" (report time). Payroll removed: "before payroll" on every P&L figure and "Payroll accounts are not included." once per section. A report missing (period, prior or trend not read yet): that section says which report and "fetched nightly"; the rest draws. Streams or other balances not configured: the section is not drawn and Data health's details say "not set up". Prior period missing: the current figures draw without the comparison column.

**Group Finance page:** unchanged except the "Last month" period and the labels of §16 (D-99 default: no new sections there).

### 17.7 Verification table (for the PR note; no amounts)

| Portal figure | Compare with, in QuickBooks Online | Date | Checked by |
|---|---|---|---|
| Cash by account, book balance | Chart of accounts, "QuickBooks balance" column | the as-of shown | finance controller |
| Cash change since Friday | Balance Sheet as of that Friday, bank lines | that Friday | finance controller |
| AR total | A/R Aging Summary, total | as-of day | finance controller |
| QuickBooks A/R account balance and difference | Balance Sheet, Accounts Receivable line | as-of day | finance controller |
| Bills due in 14 days | Unpaid Bills, due in the next 14 days | as-of day | finance controller |
| Net income before payroll, income, expenses | Profit and Loss, same dates and basis, payroll lines subtracted by hand | the window | Saurabh with the controller |
| Prior-period comparison | Profit and Loss with "Previous period" comparison columns | both windows | Saurabh |
| P&L by category | Profit and Loss section totals | the window | Saurabh |
| Income by stream | Profit and Loss, the mapped accounts added by hand | the window | finance controller |
| Monthly trend | Profit and Loss, columns by month | 12 months | Saurabh |
| Receivables aging, collections | A/R Aging Summary and Detail | as-of day | finance controller |
| Payables aging | A/P Aging Summary (differs by vendor credits, not synced) | as-of day | finance controller |
| Top 5 customers | Invoice List by customer for the window (sales receipts excluded) | the window | Saurabh |
| Top 5 expense categories | Profit and Loss expense accounts | the window | Saurabh |
| Other balances | Balance Sheet line of each account | as-of day | finance controller |

### 17.8 Open decisions (defaults build unless changed)
- **D-93** Income streams: which QuickBooks income accounts make each stream, and whether "by product" is wanted beyond that. Default: config by income accounts only; the section is hidden until the list is set (H-103).
- **D-94** Top 5 customers by (a) invoices issued in the period (default; matches Invoices & payments) or (b) QuickBooks' Income by Customer Summary (a new report fetch with customer names in the cache; includes sales receipts).
- **D-95** Prior period = the same number of days just before (default) or the whole previous period.
- **D-96** AR and Bills deltas: (a) none (default); (b) store a daily copy of the portal's own AR total and bills figure (a new table, RLS, pgTAP), deltas appear after a week.
- **D-97** Other balances: which accounts (undeposited funds, a loan payable, an intercompany account). Default: none, card hidden (H-104).
- **D-98** Days "Last month" is refreshed: 10 (default) or another number (config).
- **D-99** The group Finance page: (a) cards and "Last month" only (default); (b) the new sections too, per company.

## 18. One true as-of time per figure (T-332)

Status: proposed (planner, Dec 1, 2026). Written for the approved task T-332 (Saurabh, Dec 1, 2026: "the normalizer stores when the data it processed was read from QuickBooks; Cash, AR, bills, receivables and the weekly views show that time; AR can no longer show a new time with old figures; P&L keeps the report's own time. Migration replacing the normalizer and the read functions, pgTAP, a production part before the merge. Full review."). Decision used: D-101 (wording; the default builds). Built on top of T-330 item 1 (migrations `20261211100000_fin_normalize_fast.sql` and `20261211110000_fin_normalize_fast_followup.sql`, production part 45, H-105).

Everything in §3 applies. Rule 1: every function takes the lane. Rule 3: no new table; the one new column is on `fin.normalize_runs`, which already has `lane_id` and RLS (the health view), and gets pgTAP in the same change. Rule 7: every time comes from SQL; the page only formats and picks which time to draw. Rule 11: times are `timestamptz`. Rule 12: agents never run the production part.

### 18.1 Why

From the diagnosis (`.agent/notes/T-329.md` §2, and the backlog sections T-329 and T-330): processing stopped on Nov 27 while the sync went on. The Cash, AR, bills and receivables figures stayed at the last successful processing, but their "As of" was a processing time, not a QuickBooks time. Two faults follow from that, both PROVEN from the code:
- **A fresh time over old figures.** The daily processing run at 00:00 UTC (`fin-sync.ts`) stamps a new processing time even when no sync succeeded for days. AR, bills and the receivables views use the processing time, so they could say "As of" today with figures of last week.
- **A time later than the data.** Even when everything works, a processing time is later than the moment the data was read from QuickBooks (the sync start), and with a long-running or failed processing it can be hours or days later.

T-330 added notices that say when processing is behind the sync. They make the fault visible; they do not give each figure an honest time. T-332 does.

### 18.2 What each figure says today, and what it will say (read Dec 1, 2026)

`home_finance_context` (newest body in `20261210100000_finance_left_out_bank_accounts.sql`) gives every reader two times: `last_sync_at` = the newest `core.connections.last_sync_at` over the lane's current QuickBooks connections (the END of the last successful sync of any trigger, set by `recordOutcome` in `packages/connectors/src/sync/store.ts`), and `last_normalized_at` = the newest `fin.normalize_runs.finished_at` over the current connections (the END of the last successful processing). Note that both are the NEWEST over the connections, so with two connections the older connection's figures carry the newer connection's time.

No `fin.v_*` views exist (searched every migration; the views listed in §6 were never built: the `core.*` functions below took their place). The assistant has no finance tool (`packages/ai/src/tools/catalog.ts` registers only `mailTool` and `meetingsTool`), so nothing there changes.

| Figure (where it is drawn) | As-of today, and where it comes from | As-of after T-332 |
|---|---|---|
| Cash card total (Finance Overview, Home tile, group Home money cell) | `home_finance.cash_as_of` = `least(coalesce(last_sync_at, last_normalized_at), coalesce(last_normalized_at, last_sync_at))` (`20261210110000_finance_basis_periods_parent.sql`, the cash block). The older of the last sync END and the last processing END: still later than the read. | `data_read_at` (§18.3) |
| Cash by account, the line under each account (Finance Overview) | The page draws `cash.asOf ?? asOf` as "Book balance as of {t}" (`apps/web/components/finance-page.tsx`, `CashSection`; T-330 replaced "Last sync" by this). | `data_read_at`, the same for every account (§18.5) |
| Cash tab, Today column | `finance_cash.columns[0].as_of` = the same `least(...)` (`20261208100000_finance_cash_report.sql`); drawn as "Books synced {t}" (`finance-cash.tsx`). | `data_read_at`, drawn as "As of {t}" |
| Cash tab, each Friday column (stored weekly snapshot) | `min(fin.cash_book_balances.as_of)`: the Balance Sheet report's own time (Intuit's production time when plausible, else the fetch time: `reports-job.ts`, `plausibleAsOf`). Drawn "Read {t}". | Unchanged. A stored snapshot keeps the time of the report it was made from; the processing run plays no part in it. |
| AR over 30 days (Home tile, Home Finance section, group Home money cell) | `home_finance.as_of` = `coalesce(last_normalized_at, last_sync_at)` (`20261210110000`). | `data_read_at` |
| Accounts receivable card total (Finance Overview, group Finance page) | `finance_overview.as_of` = `coalesce(last_normalized_at, last_sync_at)` (`20261211100000_fin_normalize_fast.sql`). | `data_read_at` |
| QuickBooks A/R account line (§16.4) | `finance_overview.ar_account_as_of` = `last_normalized_at`. Not drawn today: the line is held back while D-100 is open (`ar_account_reason = 'not_verified_yet'`). | `data_read_at` (§16.4 said T-332 replaces it) |
| Bills due in 14 days (Finance card, Home tile) | `home_finance_detail.as_of` = `coalesce(last_normalized_at, last_sync_at)` (`20261123100000_finance_current_connections.sql`). | `data_read_at` |
| Receivables aging section, oldest invoices (Finance Overview, Home Finance section) | `home_finance_detail.as_of`; the Home section note uses `finance.asOf ?? detail.asOf` (`home-finance-section.tsx`). | `data_read_at` |
| Receivables tab (aged AR by customer) | `finance_receivables.as_of` = `coalesce(last_normalized_at, last_sync_at)` (`20261206100000_finance_reports_ar_weekly.sql`); drawn "data from {t}". The check line refuses a report dated before the New York date of `last_normalized_at` (`older_than_data`). | `data_read_at`; the check line compares with the New York date of `data_read_at` (§18.5) |
| Receivables tab check line (QuickBooks' AgedReceivables total) | The report's `params.report_date`. | Unchanged |
| Invoices and payments by week (Weekly tab) | `finance_weekly.as_of` = `coalesce(last_normalized_at, last_sync_at)` (`20261206100000`); drawn "data from {t}". The week detail (`finance_week_detail`) returns no time. | `data_read_at`; week detail unchanged |
| Net income, every period, both bases (Finance card, Home tile, group pages) | `pnl_as_of` = `fin.report_cache.as_of` of the cached report (`finance_pnl_window`, newest body in `20261210160000_finance_review_fixes.sql`). `finance_pnl.as_of` is a processing time but is drawn nowhere (the card draws `reportAsOf` = `pnl_as_of`). | Unchanged, both bases: the report's own time. `finance_pnl` and `finance_pnl_window` are not touched. |
| Reports list ("Cached {t}") | `fin.report_cache.as_of` | Unchanged |
| Group money sum (cash and AR columns) | The earliest of the companies' `cash.asOf ?? asOf` and `asOf` (`apps/web/lib/group-money-sum.ts`). | The earliest `data_read_at`; a company without one refuses the sum ("no as-of time for {Company}", the existing condition) |
| Group money sum (P&L column) | `pnl.asOf ?? asOf` | Unchanged |
| Controls "Last QuickBooks sync" | `last_sync_at` | Unchanged |
| Controls "Last data processing" | `finance_overview.last_normalized_at` | Unchanged (a health fact, not a figure's time); a new row shows `data_read_at` (§18.6) |

The existing keys `as_of`, `cash_as_of`, `last_sync_at` and `last_normalized_at` keep their values (the app that is live today keeps drawing what it draws now, §18.9). The page built by T-332 draws `data_read_at` instead.

### 18.3 The read time of a processing run (decision, item 1)

**The rule.** For one processing run of one connection, the read time is the START (`core.sync_runs.started_at`) of the newest sync run of that connection that, at the moment the processing run begins, is recorded as:
- `job = 'sync'` (the reports job and the processing job also write rows into `core.sync_runs`, with `job` = `reports` or `normalize`: `20261117100000_connector_api_errors.sql`),
- `status = 'succeeded'`,
- `kind in ('full', 'incremental')`,
- `trigger <> 'webhook'`,

and never earlier than the read time stored by this connection's previous processing run. If neither exists, the read time is null. If the value found is later than the processing run's own start (clock difference, see below), the run's own start is stored instead.

**Why the start of a succeeded, whole-connection sync.**
- A sync's records carry `synced_at` = the instant the connector began that run (`sync.ts`: `syncedAt = new Date(deps.now())`, taken before any read), and `core.sync_runs.started_at` is written before the connector is called (`store.ts`, `start`). Every record a run delivers was read from QuickBooks at or after that start. The start is therefore never later than the truth.
- A run is marked succeeded only after the connector has returned, and the connector returns only after every batch was written (`sink` is awaited per batch; `job.ts` calls `finish` after the runner). So a run that is "succeeded" when the processing run looks has all its records committed, and the processing run's later statements see them (each statement of the function reads committed data at its own start).
- **Incremental runs.** QuickBooks' Change Data Capture returns every object changed since the cursor; the cursor is the start of the last fully successful run minus a small overlap (`sync.ts` header, `runners.ts`). An object that the CDC answer does not return was unchanged at the time of the call, which is after the run's start. Account balances move without `LastUpdatedTime`, so every run that includes accounts re-reads ALL accounts (`sync.ts`, T-243 block). So after a succeeded incremental run, the whole raw set is at least as fresh as that run's start. A CDC answer that hits Intuit's cap turns the run into a full reload (`sync.ts`), which is still one run with one start.
- **Full reload.** A full run reads every object after its start: the same rule holds.
- **Webhook runs are not counted.** A webhook asks for a subset of entity types (`qbo-webhook-sync.ts` sends `objectTypes`); such a run does not advance the cursor and does not re-read the other types, so its start says nothing about them. `core.sync_runs` does not record the subset, so the rule leaves out every row with `trigger = 'webhook'`. A webhook run that fell back to a whole-connection run (`runners.ts`, the `invalid_input` path) is also left out: the time is then older than it could be, never newer. Only the webhook function sends `objectTypes` today (searched `apps/web` and `packages/core`); a test pins that (§18.11, U-9).
- **A sync running while the processing runs.** Its row says `running`, so it is not counted; some of its records may already be in the raw table and get processed. The figures are then a little newer than the time they claim. That is allowed: the time is never later than the truth.
- **A failed or partial sync.** Not counted. Records it wrote before failing are newer than the claimed time, as above. A sync whose finish could not be logged is cancelled later as stale (`store.ts`, `STALE_RUN_MS`) and is never counted: older, never newer.
- **No succeeded sync** (a lane whose syncs all failed, or data loaded without a run row): the previous run's read time is carried; with none, null.
- **Never backwards.** The raw table only moves forward (`core.source_records_upsert` never lets an older provider version overwrite a newer one, `20261102080000_raw_source_records.sql`), so data processed now is at least as fresh as the data the previous run processed. Taking the greater of the found start and the previous run's read time is therefore still true, and keeps the time steady if `core.sync_runs` rows were ever removed (no retention removes them today: searched). The same pattern already keeps `unseen_cutoff` from moving back.
- **Two connections in one lane.** Each run stores its own connection's time. The lane's time for a figure is the OLDEST of the current connections' latest read times (§18.5), and null when any current connection has no run or its latest run has no time.
- **Clock difference.** `core.sync_runs.started_at` is written with the job server's clock (`store.ts` passes `started_at: at.toISOString()`); the processing run's `started_at` is the database clock (`clock_timestamp()`). The stored value is capped at the run's own start, which is certainly not earlier than the real read. The cap must be written as `case when v_read_at > v_started then v_started else v_read_at end`, NOT `least(v_read_at, v_started)`: Postgres' `least` ignores a null and would turn "no time" into the processing time (an invented time).

**Rejected alternatives.**
- The newest `raw.source_records.synced_at` of the records read: a sync running while the processing runs gives its own start to the whole set, which is later than the truth for every record it has not reached yet.
- The oldest `synced_at`: an incremental sync rewrites `synced_at` only for records it delivers, so an unchanged invoice keeps a months-old `synced_at`; the minimum would be far too old to be useful (it says nothing true about the set).
- `core.connections.last_sync_at`: the END of the last successful sync of any trigger (including webhook subsets): later than the truth.

**Where the function looks it up.** In `core.fin_qbo_normalize`, in the `config` step, right after the existing `v_cutoff` lines and BEFORE the working tables are built (so a sync that finishes after this point is never claimed, even if its records are processed):
```sql
select max(r.started_at) into v_read_at
from core.sync_runs r
where r.connection_id = p_connection_id and r.lane_id = p_lane and r.job = 'sync'
  and r.status = 'succeeded' and r.kind in ('full', 'incremental') and r.trigger <> 'webhook';
-- Never move back (greatest ignores a null on either side).
select greatest(v_read_at, max(n.data_read_at)) into v_read_at from fin.normalize_runs n where n.connection_id = p_connection_id;
-- Never after this run's own start; a null stays null.
v_read_at := case when v_read_at > v_started then v_started else v_read_at end;
```
The lookup uses the existing index `sync_runs_connection_started_idx (connection_id, started_at desc)`.

**What a person sees, by example (synthetic).** Alpha Co's scheduled sync starts 8:00 AM and ends 8:03 AM; processing runs 8:04 to 8:10. Every processed figure says "As of 8:00 AM ET". The noon sync fails; at 7:00 PM the daily processing run runs again: the figures still say 8:00 AM, and Controls says the processing ran at 7:00 PM.

### 18.4 Where it is stored (item 2)

- New column `fin.normalize_runs.data_read_at timestamptz` (nullable), with `check (data_read_at is null or data_read_at <= started_at)` and the comment "T-332: when the data this run processed was read from QuickBooks: the start of the newest succeeded whole-connection sync (job sync, not webhook) recorded before the run began, never earlier than the previous run's value, never after this run's start; null when unknown."
- Written by the one `insert into fin.normalize_runs` at the end of the function, the same statement and transaction that ends the run whose figures it describes (the figures and the run row commit together or not at all, as today).
- NOT inside `counts` (a count is not a time, and `counts` is size-checked JSON).
- The function's return value is unchanged (`NormalizeResultSchema` in `normalize-store.ts` drops unknown keys anyway; nothing is added).
- Old rows hold null. There is no backfill: a run row records what that run knew, and the old runs did not know it.
- Readers treat null as "not recorded": they return null and never substitute another time (§18.5). The page then says the read time is not recorded (§18.6). The first processing run after part 46 writes a time.
- RLS and grants: unchanged (select for the health view at AAL2; rows written only by the definer function). The column holds a time, no finance content.

### 18.5 SQL readers: final signatures and the keys they add (items 3 and 5)

All readers keep their arguments, security mode (invoker, except the context, which is definer), `stable`, `search_path = ''`, gate (finance view at AAL2 through `core.home_finance_context`), states and grants (`revoke all ... from public, anon; grant execute ... to authenticated, service_role`). New output columns are added at the END, so each one is `drop function` then `create function` (the return type changes), with the comment, revoke and grant repeated. Every body is the NEWEST body named below plus only the changes listed. No key is renamed or removed; no existing key changes value except `finance_overview.ar_account_as_of` and the comparison day of the receivables check line.

**`core.home_finance_context(p_lane text)`** (definer; body of `20261210100000`). Two new LAST columns:
- `data_read_at timestamptz`: for each current QuickBooks connection (`status <> 'disconnected'`, as `qbo_connections`), its latest run (`order by finished_at desc, started_at desc limit 1`, the order `finance_ar_total_readable` uses) and that run's `data_read_at`; the lane value is the oldest of these; null when the lane has no current connection, or any current connection has no run, or any latest run has a null time.
- `last_read_at timestamptz`: the newest `started_at` over the current connections of a sync run that meets the four conditions of §18.3 (`job = 'sync'`, succeeded, full or incremental, not webhook); null when none. This is "QuickBooks was last read" for the behind rule (§18.6). It hands a finance reader one more time of the same kind as `last_sync_at`, which the context already returns; the security review confirms it reveals nothing else (no counts, no errors, no other lane).
- The `allowed = false` row returns null for both.

**`core.home_finance(p_lane text)`** (body of `20261210110000`, which carries T-331's columns). New LAST columns `data_read_at timestamptz`, `last_read_at timestamptz`, from the context, in every state (null for `no_access`). They are the read time of Cash (total and every account) and AR over 30 days. P&L columns unchanged.

**`core.home_finance_detail(p_lane text)`** (body of `20261123100000`). New LAST columns `data_read_at`, `last_read_at`: the time of bills due in 14 days, the aging buckets and the oldest invoices.

**`core.finance_overview(p_lane text)`** (body of `20261211100000`, with its value check of `exclusion_marks`). New LAST columns `data_read_at`, `last_read_at`. `ar_account_as_of` becomes `c.data_read_at` (it was `c.last_normalized_at`): the A/R account balance is `fin.accounts.current_balance`, read in the same sync as every other account. Still returned only when `ar_account_reason` is null (today never, while D-100 holds the line).

**`core.finance_receivables(p_lane text)`** (body of `20261206100000`). New LAST columns `data_read_at`, `last_read_at`. The check line's comparison day becomes `coalesce((c.data_read_at at time zone 'America/New_York')::date, (c.last_normalized_at at time zone 'America/New_York')::date, v_today)`: a QuickBooks report dated on or after the day the data was read is comparable; one dated before it is `older_than_data`. Reason: the data describes QuickBooks at the read, not at the processing; the old rule refused reports dated between the two for no reason. When the read time is null the rule is today's.

**`core.finance_weekly(p_lane text, p_weeks integer default null)`** (body of `20261206100000`). New LAST columns `data_read_at`, `last_read_at`.

**`core.finance_cash(p_lane text, p_weeks integer default null)`** (body of `20261208100000`). New LAST columns `data_read_at`, `last_read_at`. The `columns` JSON is unchanged (its Today `as_of` keeps today's value for the live app); the new page draws the Today column's time from `data_read_at` and each Friday column's from its own `as_of`.

**`core.fin_qbo_normalize(p_lane text, p_connection_id uuid) returns jsonb`** (definer, service_role only; body of `20261211110000`). Same signature and return value; `create or replace`. Two changes only: the lookup of §18.3 (new variable `v_read_at timestamptz`) and `data_read_at` in the final insert.

**Not changed:** `core.finance_week_detail` (returns no time), `core.finance_pnl`, `core.finance_pnl_window`, `core.finance_default_basis`, `core.finance_ar_total_readable`, `core.finance_exclusion_marks_ready`, `core.finance_report_weeks`, `core.fin_cash_*`, `core.fin_report_cache_*`. They call the context with `select * into c` (unaffected by columns added at the end) or do not call it.

**Cash by account: one time for every account.** All bank accounts of a connection are read by the one Account query of each whole-connection sync (`sync.ts`, step 1b), so their balances share that sync's start. `fin.accounts.source_updated_at` is QuickBooks' `LastUpdatedTime`, which does NOT move when a balance moves (the T-243 comment in `sync.ts`), so it is not the balance's time and must not be shown as such. With two connections the shared time is the older connection's: true for both. The line under each account therefore keeps showing one time (now the read time); no per-account key is added.

**Lane isolation.** Every reader still answers only through the context's gate: a caller without the lane's finance view at AAL2 gets `no_access` and null times. `core.fin_qbo_normalize` keeps its lane and connection check (42501 for a connection of another lane) and is executable by service_role only. pgTAP per changed function: own lane, cross-lane denial, no finance view, AAL1, anon (§18.11).

### 18.6 The page: every time and every notice, exactly (item 4)

The page computes no figure and no time; it picks which SQL time to draw and compares two SQL times for "behind", as T-330 does. One copy of every rule and text lives in `apps/web/lib/home-finance.ts`.

**Mapping.** `HomeFinanceView` (ok), `FinanceOverview`, `HomeFinanceDetail`, the receivables, weekly and cash data of `finance-reports.ts` each gain `dataReadAt: string | null` and `lastReadAt: string | null` (detail: `dataReadAt` only is needed, both are mapped), read with `instant(row.data_read_at)` / `instant(row.last_read_at)`. Missing columns (the SQL before part 46) give null.

**The time line of a processed figure** (new `readAsOfLine(dataReadAt)` in `home-finance.ts`):
- read time known: "As of {t}" (D-101 default; t formatted by `formatAsOf`, "Dec 1, 8:00 AM ET").
- read time null: "Read time not recorded yet". No other time is drawn in its place (a processing time or a sync time would claim to be the data's time).

Where: Cash card, AR card, Bills card (Finance Overview and the group Finance page through `KPI_CARDS`); Home tiles Cash, AR over 30 days, Bills (`home-kpi-tiles.ts`, through `financeCards`); group Home money cells. Under each cash account: "Book balance as of {t}", or "Book balance: read time not recorded yet". Home Finance section note: "QuickBooks, book figures as of {t}", or "QuickBooks book figures; read time not recorded yet". Receivables tab and Weekly tab note: the part "· data from {t}" now uses `dataReadAt` (the note already begins "As of {business date}", so "data from" stays); null: "· read time not recorded yet". Cash tab Today column: "As of {t}" (it said "Books synced {t}", which named a sync but showed a mixed time), null: "Read time not recorded yet"; Friday columns unchanged ("Read {t}" / "Not read yet"). P&L lines unchanged everywhere.

**"Behind": one rule, two inputs.** `isBehind` (still the only copy) takes `{ lastSyncAt, lastReadAt, dataReadAt, processedAt }`:
- When `dataReadAt` and `lastReadAt` are both known: behind when `lastReadAt` is later than `dataReadAt` by more than `BEHIND_AFTER_MS` (6 hours, unchanged). Both are sync starts of whole-connection reads, so a webhook run (which moves `last_sync_at` without a full read) can no longer make a lane with a long sync interval look behind.
- Otherwise (the window after the deploy, or the SQL before part 46): today's rule, `lastSyncAt` against `processedAt` (= the view's `as_of`).

With two connections the lane rule compares the newest read with the oldest processed read: it may warn when one file is simply read less often. That errs towards a warning, never towards silence.

**Texts** (`staleness`, `pageNotices`, `controlRows`):

| Where | Today (T-330) | After T-332, read time known | After T-332, read time null |
|---|---|---|---|
| Page line, behind (Finance header, report tabs, Home Finance section; `finance-behind`) | "QuickBooks was last read {last sync}. These figures were last updated {processing}. Newer changes are not shown yet." | "QuickBooks was last read {last_read_at}. These figures are as of {data_read_at}. Newer changes are not shown yet." | Unchanged (today's text and rule) |
| Page line, not read lately | "QuickBooks was last read {last sync}. Figures may be out of date." | Same words; the 12-hour test and the time printed use `last_read_at` when it is known (review ruling below) | Unchanged |
| Connection note plus not read lately | "QuickBooks needs reconnecting. These figures may be out of date. QuickBooks was last read {t}." (or the degraded wording) | Unchanged | Unchanged |
| Card, tile and cell flag, behind | "Not updated since {processing}" | "Newer QuickBooks data is not shown yet" (the time is already on the as-of line beside it; repeating it is redundant) | Unchanged |
| Card flag, not read lately | "Last read {t}" | Same words; t is `last_read_at` when it is known | Unchanged |
| Controls "Last QuickBooks sync" | time, or "Behind: QuickBooks was last read {t}. Figures may be out of date." (warn) | Unchanged | Unchanged |
| Controls "Last data processing" | time, or "Behind: {behind sentence}" (warn) | time, or "Behind: {the new behind sentence}" (warn) | Unchanged |
| Controls, NEW row after "Last data processing": key `figures_read`, label "Figures are as of" | (none) | status ok, text "{data_read_at}" | status warn, text "Not recorded yet. The next data processing records it." |
| Group sum refusal, behind (condition 9) | "Sum not shown: {Company}'s figures are behind QuickBooks" | Same words; uses the new `isBehind` | Same words; today's rule |
| Group sum, cash and AR as-of | earliest `cash.asOf ?? asOf` / `asOf` | earliest `dataReadAt`; "As of {t}" | "Sum not shown: no as-of time for {Company}" (the existing condition 2: fail closed) |

**Review ruling (lead, Dec 1, 2026; code review MEDIUM).** "Not read lately" follows the last WHOLE read. As first written this section left that rule on `last_sync_at`, the end of the last successful sync of any trigger, which a webhook run (a subset of record types) refreshes. Then scheduled syncs could fail for days while webhook runs succeed, and neither notice would appear: the read times are equal (not behind) and `last_sync_at` is fresh. So: when `last_read_at` is known, the 12-hour test and every text that prints the "last read" time of this notice (page line, connection note, card flag, the warn form of the Controls row "Last QuickBooks sync") use `last_read_at`; when it is null, today's rule and time apply. One copy of the rule, in `home-finance.ts`; the limit stays 12 hours.

Nothing becomes redundant as a whole: the page line still says that newer data exists, which the as-of time alone does not; only the time inside the short flag is dropped. In Phase 2 these rows move under the Data health line (§17.6) unchanged.

**No new read.** Every new key arrives in a read the page already makes; `apps/web/tests/navigation-levels.test.ts` and `group-navigation-levels.test.ts` stay as they are.

### 18.7 The one-time equivalence proof of T-330 (pgTAP 346)

`346_fin_normalize_fast.test.sql` sections 1a and 1b compare the function with the OLD body of commit `66b96f5` (`helpers/normalizer_equivalence.psql`). T-332 changes the function on purpose (one stored column), so:
- **1a (the three helpers against their old bodies): removed**, with the old helper bodies in the helper file. It proved T-330's helper change; T-332 does not touch `fin.qbo_scan` or its wrappers, and a re-based 1a would compare the helpers with themselves.
- **1b (old against new over eight states): re-based.** The reference ("old") body becomes the body of `20261211110000_fin_normalize_fast_followup.sql` as committed (renamed into `pg_temp` as the helper does today); "new" is T-332's body. The digest of `fin.normalize_runs` leaves out `data_read_at` (as it leaves out the clock columns); every other table and every count must be IDENTICAL in all eight states. The special handling of the five `dead_*` keys moved on purpose by T-336 (a) is removed: both bodies now count marked tombstones the same way, so those keys must be equal too. Each state also asserts the new run's `data_read_at` against the sync rows of that state's fixture (the expected time is written in the test, not computed by the function under test).
- **1c (mutation test): kept**, re-pointed at T-332's body (the changed copy must still be reported as different).
- **2, 3, 4: kept** unchanged, including the assertion that `exclusion_marks` is not written.
- The header comment is rewritten to say: the reference is now `20261211110000`; the next intended change re-bases or removes 1b again.
- The scripts are run ONCE with the re-based reference and the results go into `.agent/notes/T-332.md`: `scripts/normalizer-bench/equivalence.sh` (full scale, 11 states, identical except `data_read_at`) and `scripts/normalizer-bench/fixtures-equivalence.sh` (every pgTAP fixture, 0 differences). Both take the reference from the helper file; the builder edits them only if they name `66b96f5` directly.

### 18.8 Speed (item 7)

The function took 5 to 6 seconds on its second run on the synthetic production-size dataset (`.agent/notes/T-330-normalizer.md` §5, §11). T-332 adds two indexed lookups; it must not be slower.
- Measure with `scripts/normalizer-bench/time.sh` (instrumented copy in `pg_temp`, run 1 on empty `fin.*`, ANALYZE, run 2), on the dataset of `scripts/normalizer-bench/load.sql` (it already inserts one succeeded sync run for lane `BNCH`; the builder adds a failed run, a webhook run and a `reports` row with later starts so the lookup has rows to skip, and checks that `cleanup.sql` still removes everything).
- Alternate: old (`20261211110000`), new, old, new, on a quiet machine (one builder at a time). Limit: the median of the new run-2 times is at most 10 percent above the median of the old run-2 times. Run 1 is reported, not limited. Numbers in `.agent/notes/T-332.md` and the PR note.

### 18.9 Deploy order and production part 46 (item 6)

**Is the live app correct against the new SQL?** Yes, by reading the call sites:
- Every call keeps its argument list: `home_finance` (`p_lane`), `home_finance_detail` (`p_lane`), `finance_overview` (`p_lane`), `finance_receivables` (`p_lane`), `finance_weekly` (`p_lane`), `finance_week_detail` (unchanged), `finance_cash` (`p_lane`), `finance_pnl` (unchanged) in `apps/web/lib/home-finance.ts`, `home-finance-detail.ts`, `finance-page.ts`, `finance-reports.ts`.
- The mappers read columns by name and ignore others (`toHomeFinance`, `toFinanceOverview`, `toHomeFinanceDetail`, the report mappers).
- Existing keys keep their values, except `ar_account_as_of` (drawn only without a reason; today the reason is always `not_verified_yet`, so nothing visible) and the receivables check day (it can now accept a report dated the read day; the "readable" gate is unchanged).
- So between part 46 and the deploy, a person sees exactly what they see today.

**Who calls a changed function without a person on the page?**
- `core.fin_qbo_normalize`: the processing job (`fin-qbo-normalize-connection`, through `normalize-store.ts`, service_role), after every sync and daily at 00:00 UTC. Same arguments, same result; the new body needs the new column, which is in the same part.
- The readers and the context: only the person's own session (the context returns `allowed = false` to service_role, which has no AAL2 claim). No job, retention task or other SQL function calls them, except the readers calling the context.
- No retention touches `fin.normalize_runs` or `core.sync_runs` (searched).

**Is the new app correct against the old SQL?** Yes: missing keys map to null, the page shows "Read time not recorded yet" and uses today's behind rule. So neither order breaks anything. The approved order stands: **part 46 BEFORE the merge**, so that the first deploy can show true times as soon as one processing run has written one.

**The windows.**
1. Part 46 run, app not yet deployed: today's page, unchanged.
2. Deployed, no processing run since part 46: processed figures say "Read time not recorded yet"; the Controls row "Figures are as of" is warn with "Not recorded yet. The next data processing records it."; the behind notice uses today's rule; the group sum would refuse with "no as-of time" (in production only one company has QuickBooks, so no sum row is drawn).
3. After the first processing run that follows part 46: true times. That run follows the next scheduled sync: for QuickBooks every sync "writes" (`runners.ts` returns `written` = records delivered, and every run delivers Preferences, CompanyInfo and every Account: `sync.ts`), so `shouldNormalizeAfterSync` never skips it; with the default 4-hour interval, within 4 hours. It needs part 45 in place (the processing must finish inside 60 seconds). A manual sync from Settings starts it at once.

**Part 46** (gitignored `supabase/core/bootstrap/manual-migrations/`), proven locally in a rolled-back transaction, named with their row counts in the PR note:
| File | What it does |
|---|---|
| `part-46-T-332-precheck.sql` | Read-only rows, each with `ok`: part 45 is in (`fin.qbo_scan(jsonb)` exists AND service_role may execute it, the follow-up's grant; the normalizer's body contains the follow-up's key-only `analyze pg_temp.q_cust (id)`); part 43's readers exist with their current signatures; `fin.normalize_runs.data_read_at` does NOT exist yet. |
| `part-46-T-332.sql` | One transaction: the migration's text. Refuses at the top (raise, nothing changed) when part 45 is missing or the column already exists (a second run). Ends as parts 43 and 45 end (the builder copies their ending, including any PostgREST schema reload they use). |
| `part-46-T-332-check.sql` | Read-only rows with `ok`: the column (type, nullable, check constraint, comment); every changed function's result columns include `data_read_at` and `last_read_at`; grants (readers: authenticated and service_role, not anon; normalizer: service_role only); the md5 of each function definition equals the local one; the latest run of each current QuickBooks connection is listed with `data_read_at` (null right after the part: information, not a fault). |
| `finance-read-time-after-part-46.sql` | Read-only, run the morning after: per current QuickBooks connection, the latest run's start, finish and `data_read_at`, the newest qualifying sync start, and `ok` = the run's `data_read_at` equals that start (or is the previous value while no newer sync succeeded) and is not after the run's start. Times only, no amounts. |

The human step is H-106. The production part comes before the merge; the merge comes after its check is all `ok`.

### 18.10 Build order (item 8)

**Database engineer** (one builder; app code untouched in these steps):
1. Confirm §18.2 on the branch: the newest body of each function named in §18.5 (search all migrations; a newer body than the one named wins and is the base). Find every seed or fixture that inserts `fin.normalize_runs` or `core.sync_runs` (`supabase/core/supabase/seed*.sql`, `apps/web/e2e/fixtures/*.sql`, pgTAP files) and list them in the notes. Not determined by reading: whether any seed inserts runs; this step decides it.
2. Baseline: `scripts/normalizer-bench/time.sh` on `20261211110000_fin_normalize_fast_followup.sql` (after adding the extra sync rows of §18.8 to `load.sql`).
3. Migration `supabase/core/supabase/migrations/20261212100000_fin_data_read_at.sql`: the column, constraint and comment; `core.fin_qbo_normalize` (§18.3, §18.4); `core.home_finance_context`; `core.home_finance`, `core.home_finance_detail`, `core.finance_overview`, `core.finance_receivables`, `core.finance_weekly`, `core.finance_cash` (§18.5), each with comment, revoke and grant. A header comment lists every function, its base file, and the callers answer of §18.9.
4. pgTAP: new `supabase/core/supabase/tests/347_fin_data_read_at.test.sql` (§18.11 D-1 to D-24); `346_fin_normalize_fast.test.sql` and `tests/helpers/normalizer_equivalence.psql` as §18.7; any catalog test that pins function result columns or definitions (for example 335, 336, 339) edited visibly. Run `pnpm test:db` (with `--no-reset` if a live local connection must survive).
5. Regenerate `packages/core/src/db/types.ts`.
6. Speed and equivalence: §18.8 timings; `equivalence.sh` and `fixtures-equivalence.sh` once (§18.7). Results in `.agent/notes/T-332.md`.
7. Part 46 files and the after-query (§18.9), proven locally in a rolled-back transaction, including the two refusals (without part 45: simulate by revoking the follow-up's grant inside the rolled-back transaction; a second run).
8. Full security and code review of the SQL; every BLOCKER and HIGH fixed.

**App builder** (after the database steps, on the same branch):
9. `apps/web/lib/home-finance.ts`: the two keys in `HomeFinanceView` and `toHomeFinance`; `readAsOfLine`; `isBehind`, `staleness`, `viewStaleness`, `pageNotices` with the new input (§18.6); `financeCards` (Cash and AR as-of and flags).
10. `apps/web/lib/finance-page.ts` (`FinanceOverview`, `toFinanceOverview`, `controlRows` with the `figures_read` row), `apps/web/lib/home-finance-detail.ts`, `apps/web/lib/finance-reports.ts`, `apps/web/lib/home-kpi-tiles.ts`, `apps/web/lib/group-money-sum.ts` (cash and AR as-of from `dataReadAt`, no fallback; condition 9 with the new `isBehind`).
11. Components: `finance-page.tsx` (cards, Cash by account line, notices, Controls), `finance-report-frame.tsx` (`ReportState` gains the two times), `finance-cash.tsx` (Today column), `finance-receivables.tsx`, `finance-weekly.tsx`, `home-finance-section.tsx`, `group-home-money.tsx` if it draws a time itself.
12. Tests (§18.11 U-1 to U-12) next to each file; the e2e fixture SQL gains sync rows and a run with `data_read_at`; Playwright spec `apps/web/e2e/finance-read-time.spec.ts` written, NOT run (desktop and 375 px).
13. Assistant: no finance tool exists; nothing to change (said in the PR).
14. Full security and code review; PR note `.agent/pr/T-332.md` with changes, tests, timings, the verification table (§18.12), the deploy order and H-106.

### 18.11 Tests (item 9; fixed timestamps only, all in the past, nothing depends on the time of day)

**pgTAP `347_fin_data_read_at.test.sql`** (synthetic lane data, "Alpha Co", round amounts; sync rows inserted with explicit `started_at` / `finished_at`, for example Nov 2 2026 08:00:00Z):
- D-1 Column: type `timestamptz`, nullable, the check refuses `data_read_at > started_at` (23514), the comment exists.
- D-2 One succeeded scheduled sync (start 08:00, end 08:03), then processing: the run stores 08:00, not its own start and not 08:03.
- D-3 A newer sync row `running` (start 12:00) with raw records of `synced_at` 12:00 already written: the run stores 08:00.
- D-4 A newer `failed` sync (12:00): stores 08:00. A newer `cancelled` one: stores 08:00.
- D-5 A newer succeeded `webhook` sync: stores 08:00.
- D-6 Newer succeeded rows with `job = 'reports'` and `job = 'normalize'`: stores 08:00.
- D-7 A newer succeeded `manual` run and a `connect` (full) run: each is counted (stores its start).
- D-8 No succeeded sync and no earlier run: stores null. Then an earlier run with 08:00 and still no succeeded sync row: stores 08:00 (carried).
- D-9 Never backwards: run A stores 16:00; the 16:00 sync row is deleted; run B stores 16:00. A newer succeeded sync at 20:00; run C stores 20:00.
- D-10 Clock difference: a succeeded sync whose `started_at` is later than the processing run's start stores the run's own start, and a lane with no time still stores null (the `least` pitfall of §18.3 is tested directly).
- D-11 Old rows: a run row inserted with `data_read_at` null as the latest run: every reader returns `data_read_at` null and its old keys unchanged; the next function run stores a time and the readers return it.
- D-12 "AR can no longer show a new time with old figures": processing at read 08:00 stores invoices; a later succeeded sync (16:00) changes raw invoice balances; processing is NOT run. `finance_overview` returns `data_read_at` 08:00, `last_read_at` 16:00, the old `ar_total`; `home_finance.data_read_at` 08:00. Then the noon-style case: a failed sync at 20:00 and the daily processing run: `data_read_at` 16:00 (the run processed the 16:00 data), never the processing run's time.
- D-13 Two current connections: latest reads 08:00 and 16:00: the lane value is 08:00; `last_read_at` 16:00. One of them without any run: null. One whose latest run has null: null. A disconnected third connection with a newer run is ignored.
- D-14 Every reader's `data_read_at` equals the context's value for the same lane (`home_finance`, `home_finance_detail`, `finance_overview`, `finance_receivables`, `finance_weekly`, `finance_cash`), in state ok and in the states not_connected, mapping_missing, no_data where they apply.
- D-15 `finance_overview.ar_account_as_of` equals `data_read_at` when the reason is null (use the stand-in for the gate that 346 section 3 uses) and is null with a reason.
- D-16 Receivables check line: a cached AgedReceivables report dated the read day (New York) is compared; dated the day before is `older_than_data`; with `data_read_at` null the old rule (processing day) holds. Include a read time of 03:30Z (the previous New York day) to pin the time zone.
- D-17 Weekly snapshot keeps its time: `finance_cash` Friday columns' `as_of` equals the stored `fin.cash_book_balances.as_of` whatever `data_read_at` is; the Today column's `columns[0].as_of` keeps its old value; top-level `data_read_at` is the read time.
- D-18 P&L unchanged: `finance_pnl.pnl_as_of` and `home_finance.pnl_as_of` equal `fin.report_cache.as_of` for both bases, whatever the read time.
- D-19 Old keys unchanged: `as_of`, `cash_as_of`, `last_sync_at`, `last_normalized_at` equal what the T-330 bodies returned on the same fixture.
- D-20 Lane isolation, for EACH of the seven readers and the context: own lane returns the times; a member of lane B calling with lane A gets `no_access` (context: `allowed` false) and null times (**cross-lane denial**); a lane member without the finance view gets `no_access`; the same member at AAL1 gets `no_access`; `anon` cannot execute (42501).
- D-21 `core.fin_qbo_normalize`: `anon` and `authenticated` cannot execute; service_role with lane B and a connection of lane A gets 42501 and writes no run; a lane B sync row never sets lane A's time (rows of another connection are ignored).
- D-22 `fin.normalize_runs` RLS unchanged: a health-view member of lane B sees no lane A run; a finance-only member sees none (health view needed).
- D-23 Return value of the function unchanged: the same keys as before (compared with the key list of the 20261211110000 body on the same fixture).
- D-24 The safeupdate scan (pgTAP 315) passes with the new body (no new UPDATE or DELETE is added).
- 346 as §18.7.

**Unit and component (Vitest, fixed `now`):**
- U-1 `toHomeFinance`, `toFinanceOverview`, detail and report mappers: the two keys read; missing columns give null; a non-time string gives null.
- U-2 `readAsOfLine`: "As of {t}" and "Read time not recorded yet"; never a processing time.
- U-3 `isBehind`: new rule at exactly 6 hours (not behind) and 6 hours plus one minute (behind); the webhook case (`lastSyncAt` 7 hours after `dataReadAt` but `lastReadAt` equal to it: not behind); fallback to today's rule when either read time is null.
- U-4 `staleness`: not read lately still wins; the new behind sentence and the flag "Newer QuickBooks data is not shown yet"; fallback texts unchanged.
- U-5 `pageNotices`: connection note plus not read lately gives one notice (unchanged).
- U-6 `financeCards`: Cash and AR as-of lines from `dataReadAt`; null gives "Read time not recorded yet"; P&L line from `pnl.asOf` unchanged.
- U-7 `controlRows`: the `figures_read` row after `last_processed`, ok and warn texts exactly; the "Last data processing" behind sentence.
- U-8 `sumShown`: cash and AR as-of are the earliest `dataReadAt`; a company with null refuses with "no as-of time for {Company}"; condition 9 with the new rule; P&L column unchanged.
- U-9 Source test: in `packages/core/src/inngest`, only `qbo-webhook-sync.ts` creates `conn/sync.requested` with `objectTypes`, and with `trigger: "webhook"` (the assumption of §18.3).
- U-10 Components: Cash card, AR card, Bills card, Cash by account rows, Home tiles, Home Finance section note, Receivables and Weekly notes, Cash tab Today column: the exact texts of §18.6 in both cases.
- U-11 The P&L card's read line is unchanged ("As of {report}" and "Read {report}" for last month).
- U-12 No new read: `navigation-levels.test.ts` and `group-navigation-levels.test.ts` pass unchanged.

**Playwright (written, not run):** `apps/web/e2e/finance-read-time.spec.ts`, desktop and 375 px, on seeded synthetic rows: the Overview shows "As of" the seeded sync start (not the seeded processing time) on Cash, AR and Bills and under each cash account; the Controls row "Figures are as of"; a seeded newer full read 7 hours later shows the new behind sentence and the flag; the Cash tab Today column; the P&L card keeps its report time.

### 18.12 Verification (item 10; for the PR note, no amounts)

| Portal figure | Where the time is seen | Compare with | Checked by |
|---|---|---|---|
| Cash card and Cash by account | Finance Overview "As of" and "Book balance as of"; Home Cash tile | The after-query of H-106 (the latest run's `data_read_at` equals the start of the newest scheduled sync); then QuickBooks' Chart of accounts balance, read soon after that time | Saurabh; the balance with the finance controller |
| Accounts receivable, AR over 30 days | AR card, Home AR tile | The same read time; QuickBooks A/R Aging Summary as of that day | Saurabh, finance controller |
| Bills due in 14 days | Bills card, Home Bills tile | The same read time; QuickBooks Unpaid Bills | finance controller |
| Receivables aging, Receivables tab | Section and tab note "data from {t}" | The same read time | Saurabh |
| Invoices and payments by week | Weekly tab note | The same read time | Saurabh |
| Cash tab, Today and Friday columns | Column headings | Today: the read time; Fridays: unchanged "Read {t}" | Saurabh |
| Controls "Figures are as of" | Finance Overview, Controls | The after-query's `data_read_at` | Saurabh |
| Net income (both bases) | Card read line | Unchanged: the report's time | Saurabh |
| A sync that fails | Next morning | The "As of" does not move; Controls "Last data processing" does | Saurabh (only if a sync happens to fail) |

Verifiable only in production: that production's `core.sync_runs` rows carry the job, trigger and kind values the code writes (and whether webhook runs occur there); the first processing run after part 46 records a time; the clock difference between the job server and the database (the cap makes it harmless, the after-query shows whether it was used: `data_read_at` equal to the run's start); every comparison with QuickBooks itself. Everything else is verified locally by pgTAP and Vitest.

### 18.13 How §17 uses this, and what is not in scope (item 11)

**§17's "every figure carries its as-of time".** The Phase 2 readers built later (`core.finance_book_detail`, and the Data health counts) take the processed-data time from `core.home_finance_context(p_lane).data_read_at` and return it as their `data_read_at` (with `last_read_at` for the behind rule), never `last_normalized_at`. The page draws it with `readAsOfLine` and decides "behind" with the same `isBehind`. The P&L readers of §17 (`finance_pnl_detail`, `finance_pnl_trend`) keep the report's own `as_of`, as the P&L card does. The cash change since Friday shows both times: the Friday snapshot's own `as_of` and today's `data_read_at`. §17.6's "Behind: the page notice (T-330)" means the notice as T-332 leaves it. Nothing in §17 computes a time of its own.

**Not in scope.**
- Writing `exclusion_marks` (D-100 is open; the gate stays closed; 346 section 2 keeps asserting that it is not written).
- The Overview redesign (§17, T-338 to T-344, proposed only).
- An incremental processing design (`.agent/notes/T-330-normalizer.md` §9: worth a task only when the data is ten times larger or runs approach 60 seconds again).
- Per-record read times (the raw `synced_at` of an incremental sync is not a read time of unchanged records, §18.3).
- Making the 6-hour "behind" threshold follow each company's sync interval (the page does not read `finance.qbo_sync.interval_hours`; unchanged from T-330).
- Removing the old keys (`as_of`, `cash_as_of`): they stay for the live app and for the fallback rule.

### 18.14 Open decision (the default builds)
- **D-101** The words in front of the read time on processed figures: (a) "As of {t}" (default; the words the cards already use, now with the honest time); (b) "Read from QuickBooks {t}" (says what the time is, longer on a phone tile). Until answered: (a). One constant in `home-finance.ts`; changing it later is a text change only.

