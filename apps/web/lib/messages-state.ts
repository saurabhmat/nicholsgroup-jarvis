// T-375: the company Messages page's connect state, split out of components/messages-page.tsx (moved as it was: the same two calls, one read per request and lane) so the group Teams pane can ask for the SAME state of a member company
// without importing the company's whole page. `teamsSectionFor` makes the company's own role and connection checks; the state is the signed-in person's own.
import { cache } from "react";
import { guards } from "@/lib/guards";
import { messagesStateOf, type MessagesState } from "@/lib/teams-messages";
import { teamsSectionFor } from "@/lib/teams-connection";

/** One read per request and lane, shared by the gate's early start and the body (React cache). */
export const messagesState = cache(async (laneId: string): Promise<MessagesState> => {
  const g = await guards();
  return messagesStateOf(await teamsSectionFor(g, laneId, undefined, undefined, { keepEmpty: true }));
});
