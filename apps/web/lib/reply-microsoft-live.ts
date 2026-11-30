// T-316: the Microsoft reply check (lib/reply-microsoft-rows) wired to the approvals module's own fact reader, for a caller that must not hold the module's other
// capabilities (the group fan-out, lib/group-home.ts). Only `readFacts` is handed on: a lane-filtered READ of a connection's mailbox, provider and write grant.
// Nothing is proposed, approved or executed from here, and no token or message text is read.
import { approvalsDeps } from "@nichols/approvals/wire";
import { replyableMicrosoftConnections } from "./reply-microsoft-rows";

/** The Microsoft connections of `sourceOf` whose rows may be replied to in this company (the same answer company Home shows). */
export const microsoftReplyableFor = (laneId: string, sourceOf: Readonly<Record<string, { provider: string }>> | undefined): Promise<ReadonlySet<string>> =>
  replyableMicrosoftConnections({ readFacts: approvalsDeps.readFacts }, laneId, sourceOf);
