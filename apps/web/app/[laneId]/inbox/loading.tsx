// T-230: the list-shaped skeleton (see ../loading.tsx: a boundary per segment shows it on every click).
// T-349: the Mail header is the layout's, so this is the list column only (no second header block, one status announcement for the list pane).
import { ListSkeleton } from "@/components/page-skeleton";

export default function Loading() {
  return <ListSkeleton />;
}
