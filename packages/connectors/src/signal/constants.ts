// Signal connector constants (T-394; docs/specs/signal.md 4.3, 6.1, 13). Protocol facts only: a company's bridge address and id come from `lane_config.signal.bridge`, never from code (CLAUDE.md rule 2).

export const SIGNAL_PROVIDER = "signal" as const;

/** The relay's READ and LOCAL-STATE endpoints this client may call. There is no `send` here (CLAUDE.md rule 5): sending is the approvals module's writer (T-397). */
export const SIGNAL_PATHS = {
  linkStart: "/v1/link/start",
  linkStatus: "/v1/link/status",
  contacts: "/v1/contacts",
  groups: "/v1/groups",
  unlinkLocal: "/v1/unlink-local",
  health: "/v1/health",
} as const;

/** Per request, including the body. The link start waits for signal-cli, so a little longer than a plain read. */
export const SIGNAL_TIMEOUT_MS = 15_000;
export const SIGNAL_MAX_RESPONSE_BYTES = 1_048_576;
/** The previous pair is accepted for this long after a Replace (spec 4.3); the database enforces it, the card says it. */
export const SIGNAL_PREVIOUS_PAIR_MINUTES = 30;

// ---- fixed texts of ConnectorErrors raised here (never the relay's own words; the web layer picks its sentence by these constants)
export const SIGNAL_NOT_ENABLED_MESSAGE = "Signal is not enabled for this company";
export const SIGNAL_FEATURE_OFF_MESSAGE = "This Signal feature is not enabled for this company";
export const SIGNAL_NO_SECRETS_MESSAGE = "The Signal bridge secrets are not created for this company";
export const SIGNAL_NOT_SET_UP_MESSAGE = "Signal is not set up for this company";
export const SIGNAL_LIMIT_MESSAGE = "You have linked as many Signal accounts in this company as it allows. Disconnect one to link another.";
export const SIGNAL_BAD_ANSWER_MESSAGE = "The Signal bridge answered in an unexpected way";
export const SIGNAL_LINK_FAILED_MESSAGE = "The Signal link did not finish";
export const SIGNAL_ROLE_MESSAGE = "Your role cannot link Signal in this company";
