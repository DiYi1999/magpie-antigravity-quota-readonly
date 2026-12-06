import fs from "node:fs";
import path from "node:path";
import { getCacheFile } from "./paths.mjs";

const SENTINEL_YEAR_CUTOFF = 2020;

const BUCKET_LABELS = {
  "gemini-5h": "Gemini 5h",
  "gemini-weekly": "Gemini Weekly",
  "3p-5h": "3P 5h",
  "3p-weekly": "3P Weekly",
};

export function stripBom(str) {
  const s = String(str || "");
  return s.charCodeAt(0) === 0xfeff ? s.slice(1) : s;
}

export function sleepSync(ms) {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      // fallback
    }
  }
}

export function atomicWriteJson(filePath, data, { silentOnBusy = false } = {}) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Math.random().toString(16).slice(2)}.tmp`;
  const contents = JSON.stringify(data, null, 2) + "\n";
  try {
    fs.writeFileSync(tmp, contents, { mode: 0o600 });
  } catch (err) {
    try {
      fs.unlinkSync(tmp);
    } catch {
      // There may be no partial file to remove.
    }
    throw err;
  }

  let lastErr = null;
  for (const delay of [0, 15, 30, 50]) {
    if (delay > 0) sleepSync(delay);
    try {
      fs.renameSync(tmp, filePath);
      return true;
    } catch (err) {
      lastErr = err;
      if (err?.code !== "EPERM" && err?.code !== "EBUSY" && err?.code !== "EACCES") {
        break;
      }
    }
  }
  try {
    fs.unlinkSync(tmp);
  } catch {
    // ignore cleanup error
  }
  if (silentOnBusy && ["EPERM", "EBUSY", "EACCES"].includes(lastErr?.code)) return false;
  throw lastErr;
}

export function isSentinelTimestamp(ts) {
  if (!ts || typeof ts !== "string") return false;
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return true;
  return d.getUTCFullYear() < SENTINEL_YEAR_CUTOFF;
}

export function inferWindowSeconds(bucketId) {
  const id = String(bucketId || "").toLowerCase();
  if (id.includes("5h")) return 5 * 3600;
  if (id.includes("weekly") || id.includes("7d") || id.includes("week")) return 7 * 24 * 3600;
  if (id.includes("daily") || id.includes("24h")) return 24 * 3600;
  return null;
}

export function prettyBucketName(bucketId, rawLabel) {
  if (rawLabel && rawLabel !== bucketId) return rawLabel;
  return Object.hasOwn(BUCKET_LABELS, bucketId) ? BUCKET_LABELS[bucketId] : String(bucketId);
}

export function normalizeBucket(id, raw, nowMs = Date.now()) {
  if (typeof id !== "string" || !id || !raw || typeof raw !== "object") return null;

  let remainingFraction = null;
  if (typeof raw.remaining_fraction === "number" && Number.isFinite(raw.remaining_fraction)) {
    remainingFraction = Math.max(0, Math.min(1, raw.remaining_fraction));
  } else if (typeof raw.remainingFraction === "number" && Number.isFinite(raw.remainingFraction)) {
    remainingFraction = Math.max(0, Math.min(1, raw.remainingFraction));
  } else if (typeof raw.remaining_percentage === "number" && Number.isFinite(raw.remaining_percentage)) {
    remainingFraction = Math.max(0, Math.min(1, raw.remaining_percentage / 100));
  }

  const remainingAmount =
    typeof raw.remaining_amount === "number" && Number.isFinite(raw.remaining_amount)
      ? raw.remaining_amount
      : null;

  if (remainingFraction === null && remainingAmount === null && raw.disabled !== true) return null;

  const rawReset = raw.reset_time || raw.resetTime || null;
  const sentinel = isSentinelTimestamp(rawReset);
  const resetSeconds = raw.reset_in_seconds;
  const relativeReset = Number.isFinite(resetSeconds) && resetSeconds > 0
    ? new Date(nowMs + resetSeconds * 1000)
    : null;

  // Drop incomplete/dirty reading: consumed bucket with zero/sentinel reset time
  if (raw.disabled !== true && sentinel && !Number.isFinite(relativeReset?.getTime()) &&
      remainingFraction !== null && remainingFraction < 1) {
    return null;
  }

  let resetTime = null;
  let unused = false;
  if (rawReset && typeof rawReset === "string" && !sentinel) {
    resetTime = new Date(rawReset).toISOString();
  } else if (Number.isFinite(relativeReset?.getTime())) {
    resetTime = relativeReset.toISOString();
  } else if (sentinel && remainingFraction === 1) {
    unused = true;
  }

  return {
    id: String(id),
    label: prettyBucketName(id, typeof raw.label === "string" ? raw.label : null),
    remainingFraction,
    remainingAmount,
    resetTime,
    windowSeconds: inferWindowSeconds(id),
    disabled: raw.disabled === true,
    unused,
  };
}

/**
 * Whitelist-only extraction from agy statusLine stdin JSON or agy usage --output-format json.
 * Strictly strips email, session_id, conversation_id, transcript_path, cwd, vcs.
 */
export function extractSnapshot(payload, source = "statusline") {
  if (!payload || typeof payload !== "object") return null;

  const buckets = Object.create(null);

  if (payload.quota && typeof payload.quota === "object" && !Array.isArray(payload.quota)) {
    for (const [k, v] of Object.entries(payload.quota)) {
      const norm = normalizeBucket(k, v);
      if (norm) buckets[norm.id] = norm;
    }
  }

  const groups =
    payload.command?.data?.groups ||
    payload.data?.groups ||
    (Array.isArray(payload.groups) ? payload.groups : null);

  if (Array.isArray(groups)) {
    for (const g of groups) {
      if (!g || typeof g !== "object") continue;
      const key = g.id || g.group_id || g.bucket || g.name || g.label;
      if (!key) continue;
      const norm = normalizeBucket(key, g);
      if (norm) buckets[norm.id] = norm;
    }
  } else if (groups && typeof groups === "object") {
    for (const [k, v] of Object.entries(groups)) {
      const norm = normalizeBucket(k, v);
      if (norm) buckets[norm.id] = norm;
    }
  }

  if (Object.keys(buckets).length === 0) return null;

  return {
    updatedAt: new Date().toISOString(),
    source,
    cliVersion: typeof payload.version === "string" ? payload.version : null,
    planTier:
      typeof payload.plan_tier === "string"
        ? payload.plan_tier
        : typeof payload.command?.data?.plan_tier === "string"
          ? payload.command.data.plan_tier
          : typeof payload.command?.data?.plan_name === "string"
            ? payload.command.data.plan_name
            : null,
    buckets,
  };
}

export function readCache(cacheFile = getCacheFile()) {
  try {
    const raw = stripBom(fs.readFileSync(cacheFile, "utf8"));
    const parsed = JSON.parse(raw);
    if (parsed && parsed.schemaVersion === 1) {
      return parsed;
    }
  } catch {
    // missing or unreadable
  }
  return { schemaVersion: 1, lastGood: null };
}

export function saveSnapshot(snapshot, { cacheFile = getCacheFile(), silentOnBusy = false } = {}) {
  const current = readCache(cacheFile);
  const prev = current.lastGood;
  const samePlan = !prev?.planTier || !snapshot.planTier || prev.planTier === snapshot.planTier;
  const mergedBuckets = { ...(samePlan ? prev?.buckets : {}), ...snapshot.buckets };
  const next = {
    schemaVersion: 1,
    lastGood: {
      updatedAt: snapshot.updatedAt,
      source: snapshot.source,
      cliVersion: snapshot.cliVersion || prev?.cliVersion || null,
      planTier: snapshot.planTier || prev?.planTier || null,
      buckets: mergedBuckets,
    },
  };
  return atomicWriteJson(cacheFile, next, { silentOnBusy }) ? next : current;
}

export function importManualJson(rawText, { cacheFile = getCacheFile() } = {}) {
  const text = stripBom(rawText).trim();
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end <= start) {
    return { ok: false, error: "No JSON object found in input." };
  }
  let parsed;
  try {
    parsed = JSON.parse(text.slice(start, end + 1));
  } catch {
    return { ok: false, error: "Invalid JSON syntax." };
  }
  const snap = extractSnapshot(parsed, "manual-import");
  if (!snap) {
    return { ok: false, error: "No valid quota buckets found in JSON." };
  }
  const state = saveSnapshot(snap, { cacheFile });
  return { ok: true, state };
}

function formatAge(iso, nowMs = Date.now()) {
  const time = Date.parse(iso);
  if (!Number.isFinite(time)) return "";
  const sec = Math.max(0, Math.floor((nowMs - time) / 1000));
  if (sec < 60) return `${sec}s ago`;
  if (sec < 3600) return `${Math.floor(sec / 60)}m ago`;
  if (sec < 86400) return `${Math.floor(sec / 3600)}h ago`;
  return `${Math.floor(sec / 86400)}d ago`;
}

/**
 * Converts local cache snapshot into Magpie's native auth.usage() return shape:
 * { plan, user, windows: [{ name, used, resetsAt?, span?, display? }] }
 */
export function formatMagpieUsage(cache, { accountLabel = "", nowMs = Date.now() } = {}) {
  const good = cache?.lastGood;
  if (!good || !good.buckets || Object.keys(good.buckets).length === 0) {
    return {
      plan: "Antigravity (Read-Only)",
      user: "Waiting for agy statusLine snapshot",
      windows: [],
    };
  }

  const order = ["gemini-5h", "gemini-weekly", "3p-5h", "3p-weekly"];
  const activeBuckets = Object.values(good.buckets)
    .filter((b) => b && typeof b.id === "string" && !b.disabled)
    .sort((a, b) => {
      const ia = order.indexOf(a.id);
      const ib = order.indexOf(b.id);
      if (ia !== -1 || ib !== -1) return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
      return a.id.localeCompare(b.id);
    });

  const windows = [];
  for (const b of activeBuckets) {
    const win = { name: typeof b.label === "string" && b.label ? b.label : b.id };
    if (Number.isFinite(b.remainingFraction)) {
      const usedPct = (1 - b.remainingFraction) * 100;
      // Preserve tiny positive remainders that round to 100% used.
      win.used = b.remainingFraction > 0 && usedPct >= 99.995
        ? 99.99
        : Math.max(0, Math.min(100, Number(usedPct.toFixed(2))));
    } else if (!Number.isFinite(b.remainingAmount)) {
      continue;
    }

    if (b.windowSeconds) {
      win.span = b.windowSeconds;
    }

    if (!b.unused && b.resetTime) {
      const resetMs = new Date(b.resetTime).getTime();
      if (resetMs > nowMs) {
        win.resetsAt = b.resetTime;
      } else {
        win.display = "已过重置点 · 等待下次 agy 对话更新";
      }
    } else if (b.unused) {
      win.display = "未使用";
    }

    if (win.used === undefined) {
      win.display = [`剩余 ${b.remainingAmount}`, win.display].filter(Boolean).join(" · ");
    }
    windows.push(win);
  }

  const srcTag = good.source === "manual-import" ? "manual" : "statusLine";
  const age = formatAge(good.updatedAt, nowMs);
  const cleanLabel = typeof accountLabel === "string" ? accountLabel.trim() : "";
  const isPathLike =
    !cleanLabel ||
    cleanLabel.toLowerCase() === "local" ||
    cleanLabel.includes("/") ||
    cleanLabel.includes("\\") ||
    cleanLabel.startsWith("~") ||
    cleanLabel.toLowerCase().endsWith(".json");
  const labelPrefix = isPathLike ? "" : `${cleanLabel} · `;

  return {
    plan: good.planTier || "Antigravity (Read-Only)",
    user: `${labelPrefix}${[srcTag, age].filter(Boolean).join(" · ")}`,
    windows,
  };
}
