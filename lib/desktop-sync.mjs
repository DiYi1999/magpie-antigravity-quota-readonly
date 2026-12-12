import fs from "node:fs";
import path from "node:path";
import { desktopSnapshotFiles, readDesktopSnapshots } from "./desktop.mjs";
import { quotaForSync, rememberWebDavSnapshot, syncWebDav, webDavCacheFile } from "./webdav.mjs";

const CHECK_INTERVAL_MS = 90_000;
const WRITE_SETTLE_MS = 400;

function fileStat(file) {
  try {
    return fs.lstatSync(file);
  } catch {
    return null;
  }
}

export function watchDesktopQuota(config, { desktopOptions, cacheDir, verify } = {}) {
  const files = desktopSnapshotFiles(desktopOptions);
  const directories = new Map();
  for (const file of files) {
    const dir = path.dirname(file);
    const names = directories.get(dir) ?? new Set();
    names.add(path.basename(file).toLowerCase());
    directories.set(dir, names);
  }
  const watchers = new Map();
  const controller = new AbortController();
  let fingerprint;
  let settledAt;
  let pending;
  let retryAfter = 0;
  let timer;
  let dirty = true;
  let busy = false;

  function schedule() {
    dirty = true;
    if (timer || busy || controller.signal.aborted) return;
    timer = setTimeout(() => {
      timer = undefined;
      void scan();
    }, WRITE_SETTLE_MS);
    timer.unref?.();
  }

  function refreshWatchers() {
    for (const [dir, names] of directories) {
      const stat = fileStat(dir);
      const identity = stat?.isDirectory() ? `${stat.dev}:${stat.ino}` : null;
      const previous = watchers.get(dir);
      if (previous?.identity === identity) continue;
      previous?.watcher.close();
      watchers.delete(dir);
      if (!identity) continue;
      try {
        const watcher = fs.watch(dir, { persistent: false }, (_event, name) => {
          if (!name || names.has(name.toString().toLowerCase())) schedule();
        });
        watcher.on("error", () => {
          watcher.close();
          if (watchers.get(dir)?.watcher === watcher) watchers.delete(dir);
        });
        watchers.set(dir, { identity, watcher });
      } catch {
        // The metadata check also covers missing or unwatchable directories.
      }
    }
  }

  async function scan(periodic = false) {
    if (busy || controller.signal.aborted) return;
    busy = true;
    const changed = dirty;
    dirty = false;
    try {
      refreshWatchers();
      const next = files.map(file => {
        const stat = fileStat(file);
        return stat?.isFile() ? `${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}` : "";
      }).join("|");
      if (changed || next !== fingerprint) {
        fingerprint = next;
        const snapshot = quotaForSync(readDesktopSnapshots(desktopOptions).lastGood);
        pending = snapshot && (!settledAt || snapshot.updatedAt > settledAt) ? snapshot : null;
        rememberWebDavSnapshot(webDavCacheFile(config, cacheDir, true), snapshot);
      }
      const ready = pending && Date.now() >= retryAfter;
      if ((periodic || ready) && verify && !(await verify())) {
        stop();
        return;
      }
      if (!ready || controller.signal.aborted) return;
      const result = await syncWebDav(config, pending, { signal: controller.signal });
      if (controller.signal.aborted) return;
      rememberWebDavSnapshot(webDavCacheFile(config, cacheDir), result.snapshot);
      if (!result.uploadFailed) {
        settledAt = result.snapshot.updatedAt;
        pending = null;
      } else retryAfter = Date.now() + CHECK_INTERVAL_MS;
    } catch {
      retryAfter = Date.now() + CHECK_INTERVAL_MS;
    } finally {
      busy = false;
      if (dirty) schedule();
    }
  }

  const interval = setInterval(() => void scan(true), CHECK_INTERVAL_MS);
  interval.unref?.();
  function stop() {
    controller.abort();
    clearInterval(interval);
    clearTimeout(timer);
    for (const { watcher } of watchers.values()) watcher.close();
    watchers.clear();
  }
  schedule();
  return stop;
}
