// T-306 review: a second layer behind the proxy. Under /group only the group's own pages exist (the proxy answers every other path with a real 404); anything that still
// reaches here is not a page. The group access check runs first, like every group page, so a signed-in person without the group is redirected exactly as elsewhere and an
// unknown path is never answered differently for people who may or may not have the group. Reads nothing from the path.
import { notFound } from "next/navigation";
import { loadGroup } from "@/lib/group-page";

export default async function Page() {
  await loadGroup();
  notFound();
}
