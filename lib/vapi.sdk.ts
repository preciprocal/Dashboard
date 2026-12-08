import Vapi from "@vapi-ai/web";

export const vapi = new Vapi(process.env.NEXT_PUBLIC_VAPI_PUBLIC_KEY!);

// The SDK is an EventEmitter. Emitting "error" with no listener throws
// "Unhandled error. (undefined)", which crashed the interview page whenever
// the call hit a network or meeting error outside the panel's lifetime (or
// before it subscribed). This listener is permanent so that can never happen;
// the panel adds its own for what the candidate sees.
vapi.on("error", (e: unknown) => {
  console.warn("Vapi error:", e);
});
