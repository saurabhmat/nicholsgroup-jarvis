// The fixed sentences and small constants of the Signal Messages page (T-396; docs/specs/signal.md 9.1, 9.2), in a file WITHOUT imports and without a directive: the server components, the group page and the
// one client component all read it. Nothing here holds a name, a number, a link address or text of a message; the page picks a sentence by a fixed code, never from an answer's words (rule 9).

export const SIGNAL_PAGE_TEXT = {
  /** The company has no (enabled) Signal: the page keeps today's placeholder (components/module-page, `navItem("texts")`); this is only its name for tests. */
  notKept: "Signal messages are not kept for this company, so they cannot be shown here.",
  notLinkedTitle: "Link your Signal",
  notLinkedBody: "Your Signal messages will be read by the portal's Signal bridge from the day you link it. Only you can see them here.",
  linkButton: "Link your Signal in Settings",
  cannotLink: "Signal is not available for your role in this company.",
  paused: "Signal is paused for this company.",
  noMessagesTitle: "No Signal messages yet",
  noMessagesBody: "Messages appear here from the day you linked",
  unavailable: "Signal messages could not be loaded just now. Reload the page in a minute.",
  bridgeUnreachable: "The Signal bridge cannot be reached. New messages will appear when it is back.",
  bridgeTooOld: "The Signal bridge needs an update. Messages may stop arriving.",
  bridgeAttention: "The Signal bridge needs attention. New messages may not arrive.",
  unlinked: "Signal was unlinked from your phone. Link it again to receive new messages.",
  relink: "Link it again in Settings",
  openSettings: "Open Settings",
  selectConversation: "Choose a conversation on the left.",
  conversationMissing: "That conversation is not available.",
  listEmpty: "No conversations yet.",
  loadEarlier: "Load earlier messages",
  backToList: "Back to conversations",
  unknownContact: "Unknown contact",
  unknownGroup: "Unknown group",
  unknownSender: "Unknown sender",
  you: "You",
  edited: "Edited",
  disappearing: "Disappearing message",
  unreadDot: "Unread",
  conversationsLabel: "Signal conversations",
  messagesLabel: "Messages in this conversation",
  groupConversation: "Group conversation",
  groupUnavailable: "Signal could not be reached. Reload in a minute.",
  groupBridge: "The Signal bridge cannot be reached for this company.",
  groupOpen: "Open its Messages",
  groupNone: "No Signal conversations yet.",
} as const;

/** The count line of messages the bridge could not deliver (spec 9.1): the number comes from the bridge's health reading, never content. */
export const droppedText = (n: number): string => `${n === 1 ? "1 Signal message" : `${n} Signal messages`} could not be delivered to the portal. Check Signal on your phone.`;

/** One fixed line per kind of message that has no text of its own (spec 7.1, 9.1). */
export const SIGNAL_KIND_TEXT = {
  view_once: "View-once message, open it in Signal",
  attachment_only: "Attachment, open it in Signal",
  sticker: "Sticker",
  deleted: "This message was deleted",
  unsupported: "Message not shown here, open it in Signal",
} as const;
/** The same, for the list's one-line preview. */
export const SIGNAL_PREVIEW_TEXT = {
  view_once: "View-once message",
  attachment_only: "Attachment",
  sticker: "Sticker",
  deleted: "This message was deleted",
  unsupported: "Message not shown here",
} as const;
export const SIGNAL_ATTACHMENT_NOTE = "Attachment, open it in Signal";

/** How often the open page asks its own database for news while the tab is visible (spec 9.1). */
export const SIGNAL_POLL_MS = 15_000;
/** The server's allowance for that: twelve a minute per person. */
export const SIGNAL_UPDATES_LIMIT = 12;
export const SIGNAL_UPDATES_WINDOW_MS = 60_000;
/** Messages per page, and how many pages "Load earlier" may add. */
export const SIGNAL_PAGE_SIZE = 50;
export const SIGNAL_MAX_PAGES = 20;
/** Conversations read for the list (the database caps at 200). */
export const SIGNAL_LIST_LIMIT = 100;
/** The longest preview shown in a row (the database cuts at 120). */
export const SIGNAL_PREVIEW_MAX = 120;
