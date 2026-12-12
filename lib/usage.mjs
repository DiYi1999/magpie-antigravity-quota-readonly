import os from "node:os";
import path from "node:path";
import { getCacheFile } from "./paths.mjs";
import { readCache, formatMagpieUsage, prettyBucketName } from "./cache.mjs";
import { messages } from "./i18n.mjs";
import { DESKTOP_KEY } from "./desktop.mjs";
import { createQuotaSources, newestReading } from "./sources.mjs";
import { isWebDavAuth, syncWebDav, webDavConfigFromAuth, WEBDAV_KEY } from "./webdav.mjs";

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
  return customCacheFile(auth) ?? getCacheFile();
}

function customCacheFile(auth) {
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
  return null;
}

async function resolveSyncedReading(config, sources, cli, desktop) {
  const local = newestReading([desktop, cli?.syncable ? cli : null]);
  try {
    const { snapshot } = await syncWebDav(config);
    if (snapshot) sources.rememberRemote(config, snapshot);
    const remote = snapshot ? { kind: "remote", snapshot } : null;
    const reading = newestReading([remote, local]);
    const status = !remote ? (reading || cli ? "webDavFirstLocal" : "webDavWaiting")
      : reading === remote ? "webDavRemote" : "webDavLocalNewer";
    return { reading, status };
  } catch {
    const reading = newestReading([local, sources.mirror(config)]);
    return { reading, status: reading || cli ? "webDavFallback" : "webDavFailed" };
  }
}

function renderReadings(readings, accountLabel, locale) {
  const text = messages(locale);
  const names = { cli: text.cliSnapshot, desktop: text.desktopSnapshot, remote: "WebDAV", mirror: text.webDavCached };
  const cards = readings.map(({ kind, snapshot, cached }) => {
    const remote = kind === "remote" || kind === "mirror";
    const buckets = remote ? Object.fromEntries(Object.entries(snapshot.buckets).map(([id, bucket]) => [
      id, { ...bucket, label: prettyBucketName(id) },
    ])) : snapshot.buckets;
    const card = formatMagpieUsage({ lastGood: { ...snapshot, buckets } }, { accountLabel, locale });
    for (const window of card.windows) {
      if (window.aside && window.name === text.snapshot) {
        window.name = cached ? text.cachedDesktop : names[kind];
      } else if (readings.length > 1) {
        window.name = `${names[kind]} · ${window.name}`;
      }
    }
    return card;
  });
  if (!cards.length) return formatMagpieUsage(null, { accountLabel, locale });
  return { ...cards[0], windows: cards.flatMap(card => card.windows) };
}

export async function readUsageForMagpie(getAuth, options = {}) {
  const { locale } = options;
  const text = messages(locale);
  let auth = null;
  try {
    auth = typeof getAuth === "function" ? await getAuth() : null;
  } catch {
    auth = null;
  }
  const config = webDavConfigFromAuth(auth);
  if (isWebDavAuth(auth) && !config) {
    return { plan: PROVIDER_NAME, user: WEBDAV_KEY, error: text.webDavInvalid, windows: [] };
  }
  const custom = !config && customCacheFile(auth);
  if (custom) {
    if (/^[\\/]{2}/.test(custom)) return { plan: PROVIDER_NAME, error: text.chooseLocal, windows: [] };
    return formatMagpieUsage(readCache(custom), { accountLabel: auth?.key, locale });
  }

  const sources = options.sources ?? createQuotaSources(options);
  const cli = sources.cli(config);
  const { reading: desktop, status: desktopStatus } = sources.desktop(config);
  const primary = config ? await resolveSyncedReading(config, sources, cli, desktop) : null;
  // A local CLI cache that is not connected to this WebDAV folder has no verified account match.
  const readings = config
    ? [primary.reading, cli?.syncable ? null : cli].filter(Boolean)
    : [cli, desktop].filter(Boolean).sort((a, b) => Date.parse(b.snapshot.updatedAt) - Date.parse(a.snapshot.updatedAt));
  const usage = renderReadings(readings, config ? WEBDAV_KEY : auth?.key === DESKTOP_KEY ? DESKTOP_KEY : "local", locale);
  if (!readings.length) {
    usage.windows[0].display = !config && desktopStatus && (desktopStatus === "desktopAmbiguous" || auth?.key === DESKTOP_KEY)
      ? text[desktopStatus] : text.waitingSources;
  } else if (desktopStatus === "desktopAmbiguous") {
    usage.windows.push({ name: text.desktopSnapshot, display: text.desktopAmbiguous, aside: true });
  }
  if (primary) usage.windows.push({ name: "WebDAV", display: text[primary.status], aside: true });
  return usage;
}
