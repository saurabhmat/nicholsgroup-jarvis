import "server-only";
// @nichols/approvals/server: the Approval Center for email (T-232). Server only. Import the wired dependencies from
// `./wire` (`approvalsDeps`); tests pass fakes. The public interface the briefing job (T-231d) uses is `proposeEmailAction`.
export { APPROVALS_ERROR_CODES, ApprovalsError, CHECK_SENT_FIRST_MESSAGE, NOT_ENABLED_MESSAGE, NOT_ENABLED_MICROSOFT_MESSAGE, NOT_LIVE_MESSAGE, PLACEHOLDER_MESSAGE, QBO_NOT_ENABLED_MESSAGE, TEAMS_NOT_ENABLED_MESSAGE, toApprovalsError } from "./errors";
export type { ApprovalsErrorCode } from "./errors";
export { capabilityOf, emailWriteCapability, isQboDisconnectable, QBO_DISCONNECTABLE_STATUSES } from "./capability";
export type { Capability, EmailWriteCapability } from "./capability";
// approveAndExecute / executeApproved need the write path: request code uses approveAndExecuteEmail from
// `@nichols/approvals/wire`, which keeps the writer private (T-232 security review H1).
export {
  editEmailProposal,
  hasEmailPlaceholder,
  isReplyRow,
  getApproval,
  listApprovals,
  pendingApprovalCount,
  proposeEmailAction,
  rejectAction,
} from "./email";
// T-352: the fixed texts of a forward's definite refusals, for the Approvals card (the failure codes are forward_source_gone, forward_too_long, forward_not_forwardable).
export { FORWARD_NOT_FORWARDABLE_MESSAGE, FORWARD_SOURCE_GONE_MESSAGE, FORWARD_TOO_LONG_MESSAGE } from "@nichols/connectors/comms";
export type { ApproveResult, EmailChanges, EmailComposeInput, ProposeEmailInput, ProposeResult } from "./email";
export { proposeQboDisconnect, qboExternalId } from "./qbo";
// T-286: propose a Teams message (the one-step send of T-288 builds on it). Execution is `approveAndExecuteTeamsAction` in `@nichols/approvals/wire`.
export { buildTeamsSend, proposeTeamsAction } from "./teams";
// T-288: the pure helpers the page and the route share (the gates by name, the text hash). `sendTeamsMessage` itself is in `@nichols/approvals/wire`.
export { teamsChatSendGate, TEAMS_SEND_GATES, teamsStepUpFromConfig, signalStepUpFromConfig, mondayEditingGate, MONDAY_EDITING_GATES, mondayStepUpFromConfig } from "./capability";
export type { TeamsSendGate, MondayEditingFacts, MondayEditingGate } from "./capability";
export { TeamsSendRefusal, teamsSendFailureText, teamsTextHash } from "./teams-send";
export type { SendTeamsInput, TeamsSendOutcome } from "./teams-send";
export type { ProposeTeamsInput, TeamsPlace } from "./teams";
export { hashOfRow } from "./rows";
export { ACTION_TYPES, EMAIL_ACTION_TYPES, isEmailType, isTeamsType, QBO_DISCONNECT, TEAMS_ACTION_TYPES, WRITE_ROLES } from "./types";
export type { ActionRow, ActionStatus, ActionType, QboActionType, TeamsActionType, ApprovalsDeps, ApprovalsPublicDeps, CapabilityFacts, EmailActionType, ProposerKind, Rpc, UserCtx } from "./types";
// action.reconcile_stuck (T-192); the wired sweep is `reconcileStuckLane` in `@nichols/approvals/wire`.
export { RECONCILE_BATCH, reconcileStuckActions } from "./reconcile";
export type { ActionReconciler, ReconcileDecision, ReconcileDeps, ReconcileInput, ReconcileSummary } from "./reconcile";
// T-381: Monday edits. The one user step `runMondayEdit` is in `@nichols/approvals/wire` (the writer stays private to that file); these are the fixed reasons and their texts for the page.
export { mondayEditFailureText, mondayReasonOf } from "./monday";
export type { MondayEditInput } from "./monday";
export { MONDAY_EDIT_REASONS, MONDAY_EDIT_STATUSES, MONDAY_REASON_TEXT, mondayReasonText } from "../monday-intent";
export type { MondayEditReason, MondayEditResult, MondayEditStatus } from "../monday-intent";
// T-397: Signal sending. The one user step `sendSignalMessage` is in `@nichols/approvals/wire` (the writer stays private to that file); these are the pure pieces the route (T-398) and the page share: the
// text hash the route compares with the browser's, the gates by name, the fixed result and the reason of a failure code (its sentence is `signalFailureSentence` of `@nichols/connectors/signal-write-pure`).
export { SIGNAL_SEND_GATES, signalGateOf, signalOutcomeOfFailure, signalSendInputSchema, signalTextHash } from "./signal";
export type { SignalNotSentReason, SignalSendGate, SignalSendInput, SignalSendOutcome, SignalUnknownReason } from "./signal";
