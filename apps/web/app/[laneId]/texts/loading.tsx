// T-346: the skeleton a click on "Messages" shows at once (see ../loading.tsx: a boundary per segment shows it on every click).
import { PageSkeleton } from "@/components/page-skeleton";

export default function Loading() {
  return <PageSkeleton variant="list" />;
}
