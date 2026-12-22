/*
 * Runtime configuration for the NED Result Alerter frontend.
 *
 * DEMO_MODE = true  -> form works end-to-end in the browser only (no network call).
 * DEMO_MODE = false -> POSTs {email, year, discipline, website} to `${API_BASE}/api/subscribe`.
 *
 * When the backend is deployed:
 *   - Netlify Functions (same site):  API_BASE: "", DEMO_MODE: false
 *   - FastAPI Cloud / other host:     API_BASE: "https://your-app.fastapicloud.dev", DEMO_MODE: false
 */
window.NED_CONFIG = {
  API_BASE: "",
  DEMO_MODE: false
};
