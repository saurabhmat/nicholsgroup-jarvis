// Whether the composer is drawn for a Signal conversation, and if not, which ONE gate is off (T-398; docs/specs/signal.md 10.3, 10.5). Pure over what the page already read (lib/signal-texts.ts) plus the approvals
// facts of the company (the policy list, outbound drafts, `approvals_live`) and whether the person's authenticator code is fresh. DATABASE ONLY: nothing here calls the bridge or sends. This only decides what is
// DRAWN: the send route and the database check every gate again when Send is pressed (a stale page can never send what the gates refuse).
// Order (spec 10.3): not the owner (nothing is drawn) -> unlinked from the phone -> not switched on (the company's `send`, the connection's grant, the policy class, `approvals_live`) -> text not kept
// (outbound drafts, messenger text) -> the bridge (cannot be reached, too old, needs attention) -> the authenticator code. The code is last: it is the one gate the person can lift on this page.
import type { CapabilityFacts } from "@nichols/approvals/server";
import type { OwnConnection, SignalSendInputs } from "./signal-texts";

export type SignalSendOff = "unlinked" | "not_on" | "not_kept" | "unreachable" | "too_old" | "attention" | "step_up" | "unavailable";
export type SignalSendView = { kind: "ready" } | { kind: "off"; reason: SignalSendOff } | { kind: "none" };

/** The approvals facts the gates read (a subset of `CapabilityFacts`: nothing about another provider). */
export type SignalSendFacts = Pick<CapabilityFacts, "writeActionsAllowed" | "approvalsLive"> & { storeOutboundDrafts?: boolean | undefined };

const DAY_MS = 86_400_000;
/** The bridge program is "too old" over 90 days after its release date (the page's own band says the same, lib/signal-texts.ts). */
export function bridgeTooOld(releasedOn: string | null, nowMs: number): boolean {
  if (releasedOn === null) return false;
  const released = Date.parse(`${releasedOn}T00:00:00Z`);
  return !Number.isNaN(released) && Math.floor((nowMs - released) / DAY_MS) > 90;
}

export type SignalSendInput = {
  inputs: SignalSendInputs;
  connection: OwnConnection | undefined;
  /** The approvals facts for that connection; null when they could not be read (then sending is off as "unavailable"). */
  facts: SignalSendFacts | null;
  stepUpFresh: boolean;
  nowMs: number;
};

export function signalSendViewOf(i: SignalSendInput): SignalSendView {
  const c = i.connection;
  if (c === undefined) return { kind: "none" }; // not the owner of the conversation's connection: nothing is drawn
  if (c.status === "reconnect_required") return { kind: "off", reason: "unlinked" };
  if (c.status !== "active" && c.status !== "degraded") return { kind: "none" };
  if (i.facts === null) return { kind: "off", reason: "unavailable" };
  const f = i.facts;
  if (!i.inputs.laneSendFeature || !c.sendGranted || !f.writeActionsAllowed.includes("signal_send") || !f.approvalsLive) return { kind: "off", reason: "not_on" };
  if (f.storeOutboundDrafts !== true || !i.inputs.keepsText) return { kind: "off", reason: "not_kept" };
  const b = i.inputs.bridge; // null: no reading has been stored yet (not a gate: the writer fails closed with its own fixed reason if the bridge is not there)
  if (b !== null && !b.reachable) return { kind: "off", reason: "unreachable" };
  if (b !== null && bridgeTooOld(b.programReleasedOn, i.nowMs)) return { kind: "off", reason: "too_old" };
  if (c.status === "degraded") return { kind: "off", reason: "attention" };
  if (!i.stepUpFresh) return { kind: "off", reason: "step_up" };
  return { kind: "ready" };
}

/** What the page's gates read beyond its own reads: the approvals facts of a connection and whether the authenticator code is fresh. */
export type SignalSendDeps = {
  readFacts: (laneId: string, connectionId: string) => Promise<SignalSendFacts>;
  stepUpFresh: (laneId: string) => Promise<boolean>;
  now?: () => number;
};

/** One view per own connection id. A fact that cannot be read makes THAT connection "unavailable" (the composer says so); it never throws into the page. */
export async function signalSendViewsWith(deps: SignalSendDeps, laneId: string, inputs: SignalSendInputs): Promise<Record<string, SignalSendView>> {
  const nowMs = (deps.now ?? Date.now)();
  let fresh: boolean | null = null;
  const out: Record<string, SignalSendView> = {};
  for (const connection of inputs.connections) {
    let facts: SignalSendFacts | null = null;
    try {
      facts = await deps.readFacts(laneId, connection.id);
    } catch {
      facts = null; // the class is not even logged: nothing here is content, and the page's own read already reports an outage
    }
    // the code is asked only when every other gate is open: it is the last gate and the only one the person can lift here
    let view = signalSendViewOf({ inputs, connection, facts, stepUpFresh: true, nowMs });
    if (view.kind === "ready") {
      fresh ??= await deps.stepUpFresh(laneId).catch(() => false);
      view = signalSendViewOf({ inputs, connection, facts, stepUpFresh: fresh, nowMs });
    }
    out[connection.id] = view;
  }
  return out;
}

