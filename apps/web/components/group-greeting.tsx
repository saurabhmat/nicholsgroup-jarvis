// The group Home greeting (T-307): "Good morning" at once, the first name (in the italic accent, as company Home draws it) once the person's own profile row is read through the
// shared helper, on the FIRST member's lane id, through the group's one fan-out function (lib/group-home.ts), which accepts only the object `loadGroup()` returned: this server component receives that object itself from the page (server to server, never sent to a client component). The group file itself issues no query.
import { groupFirstName } from "@/lib/group-home";
import type { LoadedGroup } from "@/lib/group-page";
import { homeHeading } from "@nichols/ui";

export async function GroupGreeting({ group, now }: { group: LoadedGroup; now: Date }) {
  const heading = homeHeading(await groupFirstName(group), now);
  return (
    <>
      {heading.lead}
      {heading.accent ? (
        <>
          {" "}
          <em data-slot="accent" className="font-normal italic text-accent-italic">
            {heading.accent}
          </em>
        </>
      ) : null}
    </>
  );
}
