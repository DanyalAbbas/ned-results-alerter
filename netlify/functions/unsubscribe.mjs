import { handleUnsubscribe, jsonResponse } from "./lib/app.mjs";
import { createBlobStores } from "./lib/store.mjs";

export default async function unsubscribe(request) {
  try {
    return await handleUnsubscribe(request, { stores: createBlobStores(), env: process.env });
  } catch (err) {
    console.error("unsubscribe: unhandled error", err);
    return jsonResponse(500, { error: "Something went wrong on our side. Please try again." });
  }
}
