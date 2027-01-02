import { Card } from "@/shared/ui/card";
import { Skeleton, SkeletonLine } from "@/shared/ui/skeleton";

/** Stands for the chat until it is there, in the same box. */
export function EventChatSkeleton() {
  return (
    <Card aria-busy="true" data-slot="event-chat" className="gap-3 p-4">
      <p className="text-sm/5"><SkeletonLine className="w-1/2" /></p>
      <div className="h-12 text-sm/6"><SkeletonLine className="w-5/6" /><SkeletonLine className="w-2/3" /></div>
      <Skeleton className="h-10 rounded-full" />
    </Card>
  );
}
