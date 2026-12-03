// Sign-out in the browser (T-349 review): the tab's unsent drafts and the mail pane's notes are removed, the SERVER ends the session first, and only then the page is LEFT BY A FULL LOAD of /sign-in. Next keeps recently
// visited routes in the page, hidden; a soft navigation would leave an opened mail's text (or a Finance page) in the tab's DOM for the next person on a shared device. A failed sign-out throws and does not navigate,
// so it never looks like a successful one.
import { clearListPrevNotes } from "./inbox-links";
import { clearAllDrafts } from "./reply-draft-store";

export const SIGN_IN_PATH = "/sign-in";

export async function endSessionAndLeave(action: (formData: FormData) => void | Promise<void>, formData: FormData, leave: (to: string) => void = (to) => window.location.replace(to)): Promise<void> {
  clearAllDrafts();
  clearListPrevNotes();
  await action(formData); // throws when the session could not be ended: no navigation then
  leave(SIGN_IN_PATH);
}
