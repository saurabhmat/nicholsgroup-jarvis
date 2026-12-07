// The fixed GraphQL query texts of the Monday READ side (T-378; spec 6.2). This task has no write code: every text here begins with `query`, and no other text can be sent (the HTTP wrapper takes
// an operation NAME from this closed table, never a string from data, so a variable can only change a value, not the shape of the request). Field lists are the strict allow-list the shapes project to:
// no email, no photo, no HTML `body` (spec 6.2, P-8). Written against API version 2026-10 (see constants.ts and the PR notes for what is confirmed).

const ITEM_FIELDS = `id name updated_at group { id } column_values { id text value }`;
const ITEMS_FIELDS = `cursor items { ${ITEM_FIELDS} subitems { ${ITEM_FIELDS} } }`;

export const MONDAY_QUERIES = {
  // monday.me
  me: `query { me { id name } account { id slug } }`,
  // monday.users: only `id name` exist usefully in 2026-10; active users are chosen with the query's own argument. A paged scan with an explicit limit (the default is 200, above 1,000 is refused).
  users: `query ($limit: Int!, $page: Int!) { users(limit: $limit, page: $page, status: [ACTIVE]) { id name } }`,
  // `status` is a list of the upper-case enum `UserStatus` (ACTIVE, INACTIVE, PENDING), confirmed in Monday's reference on Dec 7, 2026. The same without the filter is used once only when the filtered form is refused as a malformed query.
  usersPlain: `query ($limit: Int!, $page: Int!) { users(limit: $limit, page: $page) { id name } }`,
  // monday.discover
  folders: `query ($ws: [ID!], $limit: Int!, $page: Int!) { folders(workspace_ids: $ws, limit: $limit, page: $page) { id name parent { id } } }`,
  workspaceBoards: `query ($ws: [ID!], $limit: Int!, $page: Int!) { boards(workspace_ids: $ws, state: active, limit: $limit, page: $page) { id name type board_folder_id } }`,
  // monday.board_names
  boardNames: `query ($ids: [ID!], $limit: Int!) { boards(ids: $ids, state: active, limit: $limit) { id name state } }`,
  // `boards(ids)` also returns 25 boards by default: the forms below ask for at most 5 boards (or one), so no `limit` is needed; `boardNames` sends one because it asks for up to 100.
  // monday.boards (up to 5 boards) and monday.next_items
  boards: `query ($ids: [ID!], $limit: Int!) { complexity { before after reset_in_x_seconds } boards(ids: $ids) { id name columns { id title type settings } groups { id title color } items_page(limit: $limit) { ${ITEMS_FIELDS} } } }`,
  nextItems: `query ($cursor: String!, $limit: Int!) { complexity { before after reset_in_x_seconds } next_items_page(limit: $limit, cursor: $cursor) { ${ITEMS_FIELDS} } }`,
  // monday.subitem_columns
  subitemColumns: `query ($ids: [ID!]) { boards(ids: $ids) { id columns { id title type settings } } }`,
  // monday.item_place
  // `items(ids)` returns 25 items unless `limit` is sent (maximum 100): the limit is always the number of ids.
  itemPlace: `query ($ids: [ID!], $limit: Int!) { items(ids: $ids, limit: $limit) { id board { id } group { id } parent_item { id board { id } } } }`,
  // monday.updates: plain text only, `body` (HTML) is never requested
  // one id only, so the default of 25 items is not a limit here
  updates: `query ($ids: [ID!], $limit: Int!) { items(ids: $ids) { id updates(limit: $limit) { id text_body created_at creator { id name } } } }`,
  // T-381, the READS the write side needs (reads only: the mutations are in ./write-client.ts and nowhere else).
  // monday.item_state: one item with its cells, for the drift check, the read-back and the lookups. `limit` is the number of ids (see itemPlace).
  itemState: `query ($ids: [ID!], $limit: Int!) { items(ids: $ids, limit: $limit) { id name state group { id } board { id } parent_item { id board { id } } column_values { id text value } } }`,
  // monday.board_schema: the live columns and groups of ONE board (a subitems board too): column types, status labels, the groups a move may name.
  boardSchema: `query ($ids: [ID!]) { boards(ids: $ids) { id columns { id title type settings } groups { id title } } }`,
  // monday.group_items and monday.next_group_items: the lookup after an unknown outcome of an item create (no sort order is assumed: pages are followed to a cap).
  groupItems: `query ($ids: [ID!], $group: [String], $limit: Int!) { boards(ids: $ids) { groups(ids: $group) { id items_page(limit: $limit) { cursor items { id name state created_at creator_id } } } } }`,
  nextGroupItems: `query ($cursor: String!, $limit: Int!) { next_items_page(limit: $limit, cursor: $cursor) { cursor items { id name state created_at creator_id group { id } } } }`,
  // monday.subitems_of: the lookup after an unknown outcome of a subitem create.
  subitemsOf: `query ($ids: [ID!], $limit: Int!) { items(ids: $ids, limit: $limit) { id subitems { id name state created_at creator_id } } }`,
} as const;

export type MondayOperation = keyof typeof MONDAY_QUERIES;
