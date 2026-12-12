import os from "node:os";
import path from "node:path";
import { getCacheFile } from "./paths.mjs";
import { atomicWriteJson, readCache, formatMagpieUsage, prettyBucketName } from "./cache.mjs";
import { messages } from "./i18n.mjs";
import { DESKTOP_KEY, readDesktopSnapshots } from "./desktop.mjs";
import { isWebDavAuth, quotaForSync, syncWebDav, webDavCacheFile, webDavConfigFromAuth, WEBDAV_KEY } from "./webdav.mjs";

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

function rememberWebDavSnapshot(file, snapshot) {
  if (!snapshot) return;
  try {
    if (readCache(file).lastGood?.updatedAt >= snapshot.updatedAt) return;
    atomicWriteJson(file, { schemaVersion: 1, lastGood: snapshot }, { silentOnBusy: true });
  } catch {
    // A local write failure must not hide an available remote snapshot.
  }
}

async function readWebDavUsage(config, { locale, desktopOptions, cacheDir, cliCacheFile }) {
  const text = messages(locale);
  const mirror = webDavCacheFile(config, cacheDir);
  const desktopCache = mirror.replace(/\.json$/, "-desktop.json");
  const localDesktop = config.mode === "desktop"
    ? quotaForSync(readDesktopSnapshots(desktopOptions).lastGood) : null;
  rememberWebDavSnapshot(desktopCache, localDesktop);
  let snapshot;
  let status = text.webDavRemote;
  try {
    const synced = await syncWebDav(config, localDesktop);
    snapshot = synced.snapshot;
    if (snapshot) rememberWebDavSnapshot(mirror, snapshot);
    else status = text.webDavWaiting;
    if (synced.uploadFailed) status = text.webDavUploadFailed;
  } catch {
    status = text.webDavFailed;
    const local = config.mode === "cli" ? quotaForSync(readCache(cliCacheFile).lastGood)
      : config.mode === "desktop" ? quotaForSync(readCache(desktopCache).lastGood) : null;
    const previous = quotaForSync(readCache(mirror).lastGood);
    snapshot = local && (!previous || local.updatedAt >= previous.updatedAt) ? local : previous;
    snapshot ??= localDesktop;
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

export async function readUsageForMagpie(getAuth, { locale, desktopOptions, cacheDir, cliCacheFile } = {}) {
  let auth = null;
  try {
    auth = typeof getAuth === "function" ? await getAuth() : null;
  } catch {
    auth = null;
  }
  if (isWebDavAuth(auth)) {
    const config = webDavConfigFromAuth(auth);
    if (!config) return { plan: PROVIDER_NAME, user: WEBDAV_KEY, error: messages(locale).webDavInvalid, windows: [] };
    return readWebDavUsage(config, { locale, desktopOptions, cacheDir, cliCacheFile });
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
