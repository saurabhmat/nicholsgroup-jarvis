// iPhone "More" tab of the group view (T-307, spec 10.4): the group's pages that have no tab, then "Open a company" with one link per member, then the theme and sign-out
// (the phone has no side menu). A tab page, so no back link. The companies are the verified members from `loadGroup()`, never anything from the URL.
import Link from "next/link";
import { SignOutForm } from "@/components/sign-out-form";
import { ThemeToggle } from "@/components/theme-toggle";
import { readGroupModules } from "@/lib/group-home";
import { loadGroup } from "@/lib/group-page";
import { Button, GROUP_PAGES, groupScope, laneHref, MOBILE_TABS, navItem, PageHeader, scopeHref } from "@nichols/ui";
import { signOut } from "../../sign-in/actions";

export default async function Page() {
  const group = await loadGroup();
  const tabKeys = new Set(MOBILE_TABS.map((t) => t.key));
  const shown = await readGroupModules(group);
  const offered = GROUP_PAGES.filter((key) => (key === "inbox" ? shown.inbox : key === "calendar" ? shown.calendar : key === "finance" ? shown.finance : key === "messages" ? shown.messages : true));
  const pages = offered.filter((key) => !tabKeys.has(key));
  const scope = groupScope(group.name, offered);
  const row = "flex items-center gap-2 px-4 py-3 text-body min-h-11";
  return (
    <div className="flex flex-col gap-6">
      <PageHeader eyebrow={group.name} title="More" />
      {pages.length > 0 ? (
        <ul aria-label="Group pages" className="flex flex-col divide-y divide-divider rounded-card border border-border bg-card">
          {pages.map((key) => (
            <li key={key}>
              <Link className={row} href={scopeHref(scope, navItem(key).segment)}>
                {navItem(key).label}
              </Link>
            </li>
          ))}
        </ul>
      ) : null}
      <section aria-labelledby="open-company" className="flex flex-col gap-2">
        <h2 id="open-company" className="text-small font-medium text-muted-foreground">
          Open a company
        </h2>
        <ul aria-labelledby="open-company" className="flex flex-col divide-y divide-divider rounded-card border border-border bg-card">
          {group.members.map((m) => (
            <li key={m.laneId}>
              <Link className={`${row} break-words`} href={laneHref(m.laneId)}>
                {m.name}
              </Link>
            </li>
          ))}
        </ul>
      </section>
      <ThemeToggle />
      <SignOutForm action={signOut}>
        <Button type="submit" variant="outline">
          Sign out
        </Button>
      </SignOutForm>
    </div>
  );
}
