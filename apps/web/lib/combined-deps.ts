// The ready-made dependencies of the combined summary composer (T-321). The briefing domain may depend on core only, so
// the untrusted-data helpers come from here: the one place that may import both @nichols/briefing and @nichols/ai.
// T-322 passes this object to combinedInput / combinedRequest / checkCombined.
import { containsUntrustedTag, UNTRUSTED_DATA_RULE, wrapUntrusted } from "@nichols/ai";
import type { CombinedDeps } from "@nichols/briefing/domain";

export const combinedDeps: CombinedDeps = { wrapUntrusted, containsUntrustedTag, untrustedRule: UNTRUSTED_DATA_RULE };
