import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { normalizeBucket, stripBom } from "./cache.mjs";

export const DESKTOP_KEY = "desktop-powertools";

export function readPowertoolsSnapshot(file = path.join(
  os.homedir(), ".gemini", "antigravity", "plugin_data", "agy-powertools", "quota-snapshots.json",
)) {
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.size > 1024 * 1024) return {};
    const snapshots = JSON.parse(stripBom(fs.readFileSync(file, "utf8")));
    if (!snapshots || typeof snapshots !== "object" || Array.isArray(snapshots)) return {};
    const valid = [];
    for (const snapshot of Object.values(snapshots)) {
      const observedAt = new Date(snapshot?.observedAt);
      if (!Number.isFinite(snapshot?.observedAt) || snapshot.observedAt <= 0 ||
          !Number.isFinite(observedAt.getTime()) || !Array.isArray(snapshot.groups)) continue;

      const updatedAt = observedAt.toISOString();
      const buckets = Object.create(null);
      for (const group of snapshot.groups) {
        for (const bucket of Array.isArray(group?.buckets) ? group.buckets : []) {
          if (!bucket || bucket.disabled === true || !Number.isFinite(bucket.remainingFraction) ||
              bucket.remainingFraction < 0 || bucket.remainingFraction > 1) continue;
          const reset = new Date(bucket.resetTimeMs ?? bucket.resetAt);
          const resetTime = Number.isFinite(reset.getTime()) && reset.getUTCFullYear() >= 2020
            ? reset.toISOString() : null;
          const normalized = normalizeBucket(bucket.bucketId, {
            remainingFraction: bucket.remainingFraction,
            resetTime,
          }, snapshot.observedAt);
          if (!normalized) continue;
          buckets[normalized.id] = {
            ...normalized,
            capturedAt: updatedAt,
            windowSeconds: bucket.window === "weekly" ? 604800 : bucket.window === "5h" ? 18000 : normalized.windowSeconds,
          };
        }
      }
      if (Object.keys(buckets).length) valid.push({ source: "powertools", updatedAt, buckets });
    }
    // The snapshot file does not identify the currently active desktop account.
    if (valid.length > 1) return { ambiguous: true };
    return { lastGood: valid[0] };
  } catch {
    return {};
  }
}
