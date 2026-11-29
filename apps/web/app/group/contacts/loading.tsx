// T-306 review: the same skeleton the company pages show (app/[laneId]/loading.tsx), one boundary per segment so switching pages shows it on every click.
import { PageSkeleton } from "@/components/page-skeleton";

export default function Loading() {
  return <PageSkeleton />;
}
