// The group Home greeting (T-307): "Good morning" at once, the first name (in the italic accent, as company Home draws it) once the person's own profile row is read through the
// shared helper, on the FIRST member's lane id (a verified member from loadGroup). The group file itself issues no query; the read is inside `firstNameFor`.
import { guards } from "@/lib/guards";
import { firstNameFor } from "@/lib/first-name";
import { homeHeading } from "@nichols/ui";

export async function GroupGreeting({ laneId, now }: { laneId: string | undefined; now: Date }) {
  const heading = homeHeading(laneId ? await firstNameFor(await guards(), laneId) : undefined, now);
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
