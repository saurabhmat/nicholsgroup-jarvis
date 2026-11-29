// The group Home greeting (T-307): "Good morning" at once, the first name (in the italic accent, as company Home draws it) once the person's own profile row is read through the
// shared helper, on the FIRST member's lane id, through the group's one fan-out function (lib/group-home.ts). The group file itself issues no query.
import { groupFirstName, type GroupMember } from "@/lib/group-home";
import { homeHeading } from "@nichols/ui";

export async function GroupGreeting({ members, now }: { members: readonly GroupMember[]; now: Date }) {
  const heading = homeHeading(await groupFirstName({ members }), now);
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
