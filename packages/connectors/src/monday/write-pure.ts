// `@nichols/connectors/monday-write-pure` (T-381): the PURE parts of the Monday write side, safe for any importer (the approvals module now, the editors of T-382 later): the exact target and payload of each
// action, the value converter, the comment body, and the verdict functions of the write guard. No network, no secret, no server-only import, no write client: this file cannot send anything.
export {
  MONDAY_ACTION_TYPES,
  MONDAY_COMMENT_MAX,
  MONDAY_FOOTER_MAX,
  MONDAY_HIDDEN_CHARS,
  MONDAY_MAX_CELLS,
  MONDAY_NAME_MAX,
  MONDAY_PAYLOAD_VERSION,
  MONDAY_POLICY_CLASS,
  isMondayActionType,
  mondayComparable,
  mondayCommentBody,
  mondayNameOk,
  mondayProposalContent,
  mondaySubjectItem,
  mondayTextOk,
  parseMondayAction,
  type MondayAction,
  type MondayActionType,
} from "./action-schema";
export { PEOPLE_ID, cellMatches, cellText, isEditableType, isIsoDate, sameText, toMondayValue, valueFitsType, type CellInput, type ValueRefusal, type ValueResult } from "./values";
export { columnVerdict, itemVerdict, settingsVerdict, topLevelFolderOf, type BoardVerdict, type ColumnVerdict, type ItemVerdict } from "./write-guard";
export { detectRoles, isArchiveLabel, statusLabels, type BoardRoles, type MondayLabel } from "./pure";
export type { ItemCell, ItemState, BoardSchema } from "./shapes";
