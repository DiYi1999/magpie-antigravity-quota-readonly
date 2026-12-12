import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { atomicWriteJson } from "./cache.mjs";
import { getCacheDir, getHookDir } from "./paths.mjs";

export const WEBDAV_KEY = "webdav";
const AUTH_PREFIX = `${WEBDAV_KEY}:`;
export const WEBDAV_HOOK_FILE = "webdav-upload.json";
const MAX_BYTES = 256 * 1024;
export const DEFAULT_CHECK_MINUTES = 2;

export function parseCheckMinutes(value) {
  const input = String(value ?? "").trim();
  if (!input) return DEFAULT_CHECK_MINUTES;
  const minutes = Number(input);
  const delay = Math.round(minutes * 60_000);
  // setInterval uses a signed 32-bit delay in milliseconds.
  return /^(?:\d+(?:\.\d+)?|\.\d+)$/.test(input) && delay >= 1000 && delay <= 2_147_483_647
    ? minutes : null;
}

export function parseWebDavConfig(value) {
  try {
    const { folder, username, password } = value;
    // The previous default was 90 seconds. Preserve other explicitly saved intervals.
    const legacySeconds = Number(value.checkSeconds);
    const legacyMinutes = legacySeconds > 0 && legacySeconds !== 90 ? legacySeconds / 60 : undefined;
    const checkMinutes = parseCheckMinutes(value.checkMinutes ?? legacyMinutes);
    const url = new URL(folder);
    const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if ((url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) ||
        url.username || url.password || url.search || url.hash ||
        typeof username !== "string" || !username.trim() || username.includes(":") ||
        typeof password !== "string" || !password || checkMinutes === null) return null;
    url.pathname = url.pathname.replace(/\/*$/, "/");
    return { folder: url.href, username: username.trim(), password, checkMinutes };
  } catch {
    return null;
  }
}

export function isWebDavAuth(auth) {
  return typeof auth?.key === "string" && auth.key.startsWith(AUTH_PREFIX);
}

export function webDavCredentials({ folder, username, password, checkMinutes = DEFAULT_CHECK_MINUTES }) {
  return { key: AUTH_PREFIX + password, metadata: {
    webDavFolder: folder, webDavUsername: username, webDavCheckMinutes: String(checkMinutes),
  } };
}

export function webDavConfigFromAuth(auth) {
  if (!isWebDavAuth(auth)) return null;
  return parseWebDavConfig({
    folder: auth.metadata?.webDavFolder,
    username: auth.metadata?.webDavUsername,
    password: auth.key.slice(AUTH_PREFIX.length),
    checkMinutes: auth.metadata?.webDavCheckMinutes,
    checkSeconds: auth.metadata?.webDavCheckSeconds,
  });
}

export function writeHookWebDav(config, hookDir = getHookDir()) {
  const file = path.join(hookDir, WEBDAV_HOOK_FILE);
  if (config) {
    if (!fs.lstatSync(hookDir).isDirectory()) throw new Error("Invalid hook directory");
    // Existing v0.2.1 launchers expect a mode in their private upload file.
    atomicWriteJson(file, { ...config, mode: "cli", linkedAt: new Date().toISOString() });
  } else {
    const directory = fs.lstatSync(hookDir, { throwIfNoEntry: false });
    if (directory?.isDirectory()) fs.rmSync(file, { force: true });
  }
}

export function readHookWebDav(file = path.join(getHookDir(), WEBDAV_HOOK_FILE)) {
  try {
    if (!fs.lstatSync(file).isFile()) return null;
    const stateFile = path.join(path.dirname(file), "wrapper-state.json");
    if (fs.existsSync(stateFile) && JSON.parse(fs.readFileSync(stateFile, "utf8")).captureDisabled === true) return null;
    const saved = JSON.parse(fs.readFileSync(file, "utf8"));
    const config = parseWebDavConfig(saved);
    return config && { ...config, linkedAt: isoDate(saved.linkedAt) };
  } catch {
    return null;
  }
}

export function webDavCacheFile(config, cacheDir = getCacheDir(), desktop = false) {
  const scope = createHash("sha256").update(JSON.stringify([config.folder, config.username])).digest("hex");
  return path.join(cacheDir, `webdav-${scope}${desktop ? "-desktop" : ""}.json`);
}

export function sameWebDavConfig(a, b) {
  return a?.folder === b?.folder && a?.username === b?.username && a?.password === b?.password;
}

function isoDate(value) {
  const ms = typeof value === "string" ? Date.parse(value) : NaN;
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

// The shared file contains quota only. Never copy session data, arbitrary labels or account IDs.
export function quotaForSync(snapshot) {
  const updatedAt = isoDate(snapshot?.updatedAt);
  if (!updatedAt || !snapshot.buckets || typeof snapshot.buckets !== "object" ||
      Array.isArray(snapshot.buckets)) return null;
  const buckets = Object.create(null);
  for (const [id, bucket] of Object.entries(snapshot.buckets)) {
    if (!/^[a-z0-9][a-z0-9_.-]{0,119}$/i.test(id) || !bucket || typeof bucket !== "object") continue;
    const { remainingFraction, remainingAmount, windowSeconds } = bucket;
    const fraction = Number.isFinite(remainingFraction) && remainingFraction >= 0 && remainingFraction <= 1
      ? remainingFraction : null;
    const amount = Number.isFinite(remainingAmount) && remainingAmount >= 0 ? remainingAmount : null;
    const disabled = bucket.disabled === true;
    if (fraction === null && amount === null && !disabled) continue;
    buckets[id] = {
      id, remainingFraction: fraction, remainingAmount: amount, disabled,
      capturedAt: isoDate(bucket.capturedAt) ?? updatedAt,
      resetTime: isoDate(bucket.resetTime),
      unused: bucket.unused === true,
      windowSeconds: Number.isSafeInteger(windowSeconds) && windowSeconds > 0 ? windowSeconds : null,
    };
  }
  return Object.keys(buckets).length ? { updatedAt, buckets } : null;
}

async function readResponse(response) {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Empty WebDAV response");
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BYTES) throw new Error("WebDAV snapshot too large");
      chunks.push(value);
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

// Conditional writes keep a delayed machine from overwriting a newer observation.
export async function syncWebDav(config, candidate, { signal, timeoutMs = 2500, verifyFolder = false } = {}) {
  const timeout = AbortSignal.timeout(timeoutMs);
  const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const url = new URL("magpie-antigravity-quota.json", config.folder);
  const authorization = `Basic ${Buffer.from(`${config.username}:${config.password}`).toString("base64")}`;
  const request = (method, headers, body, target = url) => fetch(target, {
    method, headers: { authorization, "cache-control": "no-cache", ...headers }, body,
    signal: requestSignal, redirect: "error",
  });
  const local = quotaForSync(candidate);
  let remote = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    const response = await request("GET");
    const etag = response.headers.get("etag");
    remote = null;
    if (response.status === 200) {
      const payload = await readResponse(response);
      remote = payload?.schemaVersion === 1 ? quotaForSync(payload.lastGood) : null;
      if (!remote) throw new Error("Invalid WebDAV snapshot");
    } else {
      await response.body?.cancel();
      if (response.status !== 404) throw new Error("WebDAV GET failed");
      if (verifyFolder) {
        const folder = await request("PROPFIND", { depth: "0" }, undefined, config.folder);
        await folder.body?.cancel();
        if (folder.status !== 207) throw new Error("WebDAV folder unavailable");
      }
    }
    if (!local || (remote && remote.updatedAt >= local.updatedAt)) return { snapshot: remote };
    try {
      if (remote && !/^"[^"]*"$/.test(etag ?? "")) throw new Error("WebDAV requires a strong ETag");
      const body = JSON.stringify({ schemaVersion: 1, lastGood: local });
      if (Buffer.byteLength(body) > MAX_BYTES) throw new Error("WebDAV snapshot too large");
      const result = await request("PUT", {
        "content-type": "application/json",
        ...(remote ? { "if-match": etag } : { "if-none-match": "*" }),
      }, body);
      await result.body?.cancel();
      if (result.ok) return { snapshot: local };
      if (result.status !== 412) throw new Error("WebDAV PUT failed");
    } catch (error) {
      if (remote) return { snapshot: remote, uploadFailed: true };
      throw error;
    }
  }
  if (remote) return { snapshot: remote, uploadFailed: true };
  throw new Error("WebDAV snapshot changed during upload");
}
