// T-401: the header is the layout's, so this is the list column only.
import { CardSkeleton } from "@/components/page-skeleton";

export default function Loading() {
  return (
    <div className="p-3 sm:p-4">
      <CardSkeleton />
    </div>
  );
}
