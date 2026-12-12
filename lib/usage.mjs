import os from "node:os";
import path from "node:path";
import { getCacheFile } from "./paths.mjs";
import { readCache, formatMagpieUsage, prettyBucketName } from "./cache.mjs";
import { messages } from "./i18n.mjs";
import { DESKTOP_KEY, readDesktopSnapshots } from "./desktop.mjs";
import {
  isWebDavAuth, quotaForSync, readHookWebDav, rememberWebDavSnapshot, sameWebDavConfig,
  syncWebDav, webDavCacheFile, webDavConfigFromAuth, WEBDAV_HOOK_FILE, WEBDAV_KEY,
} from "./webdav.mjs";

export const PROVIDER_ID = "magpie-antigravity-quota-readonly";
export const PROVIDER_NAME = "antigravity-quota-readonly";

export function expandTilde(p) {
  if (typeof p !== "string") return "";
  if (p === "~") return os.homedir();
  if (p.startsWith("~/") || p.startsWith("~\\")) {
    return path.join(os.homedir(), p.slice(2));
  }
  return p;
}

export function resolveCacheFileFromAuth(auth) {
  const key = typeof auth?.key === "string" ? auth.key.trim() : "";
  if (
    key &&
    (key.toLowerCase().endsWith(".json") ||
      key.includes("/") ||
      key.includes("\\") ||
      key.startsWith("~"))
  ) {
    return path.resolve(expandTilde(key));
  }
  return getCacheFile();
}

async function readWebDavUsage(config, { locale, cacheDir }) {
  const text = messages(locale);
  const mirror = webDavCacheFile(config, cacheDir);
  let snapshot;
  let status = text.webDavRemote;
  try {
    const synced = await syncWebDav(config);
    snapshot = synced.snapshot;
    if (snapshot) rememberWebDavSnapshot(mirror, snapshot);
    else status = text.webDavWaiting;
  } catch {
    status = text.webDavFailed;
    const files = [mirror, webDavCacheFile(config, cacheDir, true)];
    const hookFile = cacheDir && path.join(cacheDir, "hook", WEBDAV_HOOK_FILE);
    if (sameWebDavConfig(config, readHookWebDav(hookFile))) {
      files.push(cacheDir ? path.join(cacheDir, "quota-cache.json") : getCacheFile());
    }
    snapshot = files.map(file => quotaForSync(readCache(file).lastGood)).filter(Boolean)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
    if (snapshot) status = text.webDavFallback;
  }
  if (snapshot) {
    for (const bucket of Object.values(snapshot.buckets)) {
      bucket.label = prettyBucketName(bucket.id);
    }
  }
  const usage = formatMagpieUsage({ lastGood: snapshot }, { accountLabel: WEBDAV_KEY, locale });
  usage.windows.push({ name: "WebDAV", display: status, aside: true });
  return usage;
}

export async function readUsageForMagpie(getAuth, { locale, desktopOptions, cacheDir } = {}) {
  let auth = null;
  try {
    auth = typeof getAuth === "function" ? await getAuth() : null;
  } catch {
    auth = null;
  }
  if (isWebDavAuth(auth)) {
    const config = webDavConfigFromAuth(auth);
    if (!config) return { plan: PROVIDER_NAME, user: WEBDAV_KEY, error: messages(locale).webDavInvalid, windows: [] };
    return readWebDavUsage(config, { locale, cacheDir });
  }
  if (auth?.key === DESKTOP_KEY) {
    const cache = readDesktopSnapshots(desktopOptions);
    const usage = formatMagpieUsage(cache, { accountLabel: DESKTOP_KEY, locale });
    if (!cache.lastGood) {
      const text = messages(locale);
      usage.windows[0].display = text[cache.status];
    }
    return usage;
  }
  const cacheFile = resolveCacheFileFromAuth(auth);
  // Windows UNC paths can cause a network filesystem lookup.
  if (/^[\\/]{2}/.test(cacheFile)) {
    return { plan: PROVIDER_NAME, error: messages(locale).chooseLocal, windows: [] };
  }
  const cache = readCache(cacheFile);
  return formatMagpieUsage(cache, { accountLabel: auth?.key, locale });
}
