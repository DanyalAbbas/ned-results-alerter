/*
 * Netlify Blobs persistence.
 *
 * Two stores (both strong consistency so a read right after a write sees it):
 *   - "subscribers": one JSON blob per subscription, key `sub_${id}`
 *   - "state":       key "snapshot" (detection snapshot), key "last_run" (best-effort status)
 */

import { getStore } from "@netlify/blobs";

export function createBlobStores() {
  const subscribers = getStore({ name: "subscribers", consistency: "strong" });
  const state = getStore({ name: "state", consistency: "strong" });

  return {
    async getSubscriber(id) {
      return (await subscribers.get(`sub_${id}`, { type: "json" })) || null;
    },

    async listSubscribers() {
      const { blobs } = await subscribers.list({ prefix: "sub_" });
      const out = [];
      for (const blob of blobs) {
        const rec = await subscribers.get(blob.key, { type: "json" });
        if (rec) out.push(rec);
      }
      return out;
    },

    /** Returns { modified: true } if the key was created, { modified: false } if it already existed. */
    async createSubscriber(record) {
      const res = await subscribers.setJSON(`sub_${record.id}`, record, { onlyIfNew: true });
      return { modified: Boolean(res && res.modified) };
    },

    async saveSubscriber(record) {
      await subscribers.setJSON(`sub_${record.id}`, record);
    },

    async getState() {
      return (await state.get("snapshot", { type: "json" })) || null;
    },

    async setState(snapshot) {
      await state.setJSON("snapshot", snapshot);
    },

    async setLastRun(status) {
      await state.setJSON("last_run", status);
    },
  };
}
