// Server part of Claire (T-366): decides, for this person and company today, whether the chat button is drawn at all.
// Mounted by the company layout in its own Suspense with a null fallback, so it never holds back the shell. Any error or
// a "no" draws nothing. The chat route still decides on every question; this adds no guard and weakens none.
import { connection } from "next/server";
import { guards } from "@/lib/guards";
import { assistantAccess } from "@/lib/assistant-access";
import { ClaireLauncher } from "@/components/claire-launcher";

export async function ClaireMount({ params }: { params: Promise<{ laneId: string }> }) {
  await connection(); // per request, never prerendered (outside the try: Next's own signal must not be swallowed)
  const laneId = (await params).laneId;
  try {
    const { client } = await (await guards()).requireLane(laneId);
    const access = await assistantAccess(client as never, laneId);
    if (!access.allowed) return null;
    return <ClaireLauncher laneId={laneId} sources={access.usable} />;
  } catch {
    return null;
  }
}
