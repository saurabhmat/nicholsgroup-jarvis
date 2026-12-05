// "May this person use the chat in this company today": the AI is configured AND the caller has at least one usable tool
// category here (T-366). One function for the Assistant page and the Claire button; any error is "no". The chat route still
// decides on every question, so this only chooses what to draw.
import { getLLMProvider } from "@nichols/ai/config";
import { toolCategories } from "@/lib/assistant";

export const CATEGORY_LABEL: Record<string, string> = { email: "Email", calendar: "Calendar", teams: "Teams" };

type Client = Parameters<typeof toolCategories>[0];

export type AssistantAccess = { configured: boolean; usable: string[]; allowed: boolean };

export async function assistantAccess(client: Client, laneId: string): Promise<AssistantAccess> {
  try {
    const configured = getLLMProvider().configured;
    const categories = await toolCategories(client, laneId);
    // Only the categories the chat has tools for.
    const usable = categories.filter((c) => c in CATEGORY_LABEL).map((c) => CATEGORY_LABEL[c] as string);
    return { configured, usable, allowed: configured && usable.length > 0 };
  } catch {
    return { configured: false, usable: [], allowed: false };
  }
}
