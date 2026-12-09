import os from "node:os";
import path from "node:path";
import { getCacheFile } from "./paths.mjs";
import { readCache, formatMagpieUsage } from "./cache.mjs";
import { messages } from "./i18n.mjs";
import { DESKTOP_KEY, readPowertoolsSnapshot } from "./powertools.mjs";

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

export async function readUsageForMagpie(getAuth, { locale, powertoolsFile } = {}) {
  let auth = null;
  try {
    auth = typeof getAuth === "function" ? await getAuth() : null;
  } catch {
    auth = null;
  }
  if (auth?.key === DESKTOP_KEY) {
    const cache = readPowertoolsSnapshot(powertoolsFile);
    const usage = formatMagpieUsage(cache, { accountLabel: DESKTOP_KEY, locale });
    if (!cache.lastGood) {
      const text = messages(locale);
      usage.windows[0].display = cache.ambiguous ? text.desktopAmbiguous : text.desktopWaiting;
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
