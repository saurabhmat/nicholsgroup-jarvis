// T-373: the `children` slot on a hard load of /group/inbox/<CODE>/<id>, where page.tsx does not match: the list as page.tsx draws it, with the address's query when Next passes it (the list rebuilds its own state from it, as the page does).
import { loadGroup } from "@/lib/group-page";
import { readInbox } from "@/lib/group-home";
import { GroupInbox } from "@/components/group-inbox-page";

export default async function Default({ searchParams }: { searchParams?: Promise<Record<string, string | string[] | undefined>> }) {
  const group = await loadGroup();
  const read = readInbox(group, (await searchParams) ?? {});
  return <GroupInbox read={read} />;
}
