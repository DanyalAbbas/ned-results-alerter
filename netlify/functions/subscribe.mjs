import { handleSubscribe, jsonResponse } from "./lib/app.mjs";
import { createBlobStores } from "./lib/store.mjs";

export default async function subscribe(request) {
  try {
    if (request.method !== "POST") {
      return jsonResponse(405, { error: "Method not allowed." }, { Allow: "POST" });
    }
    return await handleSubscribe(request, { stores: createBlobStores(), env: process.env });
  } catch (err) {
    console.error("subscribe: unhandled error", err);
    return jsonResponse(500, { error: "Something went wrong on our side. Please try again." });
  }
}
