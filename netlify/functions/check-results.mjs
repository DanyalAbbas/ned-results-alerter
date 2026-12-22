import { jsonResponse, runCheck } from "./lib/app.mjs";
import { createBlobStores } from "./lib/store.mjs";

// Every 10 minutes (UTC). Runs only on published deploys; use "Run now" in Netlify to test.
export const config = {
  schedule: "*/10 * * * *",
};

export default async function checkResults() {
  try {
    const summary = await runCheck({ env: process.env, stores: createBlobStores() });
    console.log("check-results:", JSON.stringify(summary));
    return jsonResponse(200, summary);
  } catch (err) {
    console.error("check-results: run failed", err);
    return jsonResponse(500, { ok: false, error: err && err.message ? err.message : String(err) });
  }
}
