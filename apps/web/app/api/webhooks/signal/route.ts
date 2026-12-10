// Signal bridge batches (T-395): POST /api/webhooks/signal. A static route beside the dynamic /api/webhooks/[provider] one (Next picks the static segment). The bridge signs each request with the company's
// `from_bridge` secret (path, company, time, nonce and the body's hash); the signature, the company and the connections are checked in @nichols/connectors/webhooks, on the raw bytes, before anything is parsed.
// No session, no cookies: the proxy does not touch /api/webhooks. The company comes from the signed header and the stored connections, never from an event. This route only writes rows (rule 9): no Inngest event,
// no AI call, no send. Never cached: a POST handler that reads the request is always dynamic and runs on Node by default; route segment config is a build error, so none is exported here.
import { receiveSignalWebhook } from "@nichols/connectors/webhooks";

export async function POST(request: Request) {
  return receiveSignalWebhook(request);
}

// Other methods: Next answers 405 itself (no handler exported); the handler also refuses them.
