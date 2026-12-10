// The fixed sentences of the Signal cards and their routes (T-394; docs/specs/signal.md 9.3), in a file WITHOUT server imports: the buttons are client components. The sentence shown after an
// action is chosen here from the route's fixed code, never taken from an answer's text, and no sentence holds a number, a name, a link address or a secret.

export const SIGNAL_BRIDGE_TEXT = {
  created: "Secrets created. Copy each value into the bridge service's Variables page now, then press Deploy there. They are not shown again.",
  replaced: "New secrets created. Copy each value into the bridge service's Variables page, then press Deploy there. The old pair keeps working for 30 more minutes, then it is forgotten.",
  removed: "Secrets removed. The bridge can no longer talk to the portal until new secrets are created.",
  checked: "Checked.",
  forbidden: "You cannot do that here.",
  step_up_required: "Enter a fresh authenticator code first.",
  not_set_up: "Signal is not set up for this company.",
  secrets_exist: "Secrets already exist. Use Replace secrets.",
  no_secrets: "There are no secrets yet. Create secrets first.",
  too_soon: "Checked a moment ago. Try again in a few seconds.",
  invalid: "That request was not understood.",
  unavailable: "Signal is not available right now. Nothing was changed. Try again in a minute.",
} as const;
export type SignalBridgeCode = keyof typeof SIGNAL_BRIDGE_TEXT;

export const SIGNAL_LINK_TEXT = {
  started: "Scan the code with your phone.",
  cancelled: "Link cancelled.",
  disconnected: "Signal disconnected. Also remove 'Nichols Portal' on your phone: Signal, Settings, Linked devices.",
  forbidden: "Signal is not available for your role in this company.",
  step_up_required: "Enter a fresh authenticator code first.",
  not_set_up: "Signal is not set up for this company.",
  limit: "You have linked as many Signal accounts in this company as it allows. Disconnect one to link another.",
  account_in_use: "This Signal account is already linked to another company. A Signal account can be linked to one company only.",
  bridge_unreachable: "The Signal bridge cannot be reached. Nothing was changed. Try again in a minute.",
  no_secrets: "The Signal bridge is not ready yet: its secrets have not been created. Ask an administrator.",
  not_found: "That link was not found.",
  too_soon: "Too many tries. Wait a moment.",
  invalid: "That request was not understood.",
  unavailable: "Signal is not available right now. Nothing was changed. Try again in a minute.",
} as const;
export type SignalLinkCode = keyof typeof SIGNAL_LINK_TEXT;

/** Poll answers that end a link without success. */
export const SIGNAL_POLL_TEXT = {
  expired: "The code expired. Try again.",
  failed: "The link did not finish. Try again.",
} as const;

/** What the card says about a bridge reading (fixed words per state; no relay text). */
export const SIGNAL_BRIDGE_STATE_TEXT = {
  unchecked: "Not checked yet. Press Check now.",
  unreachable: "The bridge cannot be reached. Check that the service is running and its address in settings is right.",
  secret_mismatch: "The bridge refused the secrets. Paste the current values into its Variables page and press Deploy there.",
  no_secrets: "Create the secrets first.",
  not_set_up: "Signal is not set up for this company.",
  refused: "The bridge refused the request.",
  unexpected_answer: "The bridge answered in an unexpected way.",
  reachable: "The bridge answers.",
  program_warn: "Update the Signal bridge within two weeks.",
  program_too_old: "The Signal bridge program is too old and may stop working. Update it now.",
  instance_refused: "A second copy of the bridge is running and was refused. Make sure only one copy runs.",
  program_check_failed: "The bridge's own program check failed.",
  dropped: "The bridge could not deliver some messages to the portal.",
} as const;

/** The link page polls every POLL_MS for at most POLL_MAX_MS (spec 9.3). */
export const POLL_MS = 2_000;
export const POLL_MAX_MS = 180_000;
