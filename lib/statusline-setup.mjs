import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  APP_DIR_NAME,
  findAgyBinary,
  getAgySettingsFile,
  getCacheDir,
  getCacheFile,
  getWrapperStateFile,
  isWsl,
} from "./paths.mjs";
import { atomicWriteJson, readCache, stripBom } from "./cache.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const TEE_SCRIPT_PATH = path.resolve(__dirname, "..", "bin", "statusline-tee.mjs");
const WIN_BAD_CHARS = /[%!^&()",;=\r\n]/;

function resolveTargetFile(filePath) {
  try {
    if (fs.existsSync(filePath) && fs.lstatSync(filePath).isSymbolicLink()) {
      return fs.realpathSync(filePath);
    }
  } catch {
    // ignore
  }
  return filePath;
}

function windowsLauncher(cacheDir) {
  return path.join(cacheDir, "statusline-tee.cmd");
}

function quoteShell(value) {
  return "'" + value.replace(/'/g, "'\\''") + "'";
}

function isOurCommand(command, { cacheDir, saved, target }) {
  if (typeof command !== "string") return false;
  if (saved?.settingsFile === target && saved.installedCommand === command) return true;
  const launcher = windowsLauncher(cacheDir).replace(/\\/g, "/");
  const suffix = ` ${quoteShell(TEE_SCRIPT_PATH)}`;
  return command === launcher || command === `call "${launcher}"` ||
    (command.endsWith(suffix) && /^'(?:[^']|'\\'')*'$/.test(command.slice(0, -suffix.length)));
}

function readWrapperState(file, target) {
  try {
    const saved = JSON.parse(fs.readFileSync(file, "utf8"));
    if (saved && Object.hasOwn(saved, "originalStatusLine") &&
        (!saved.settingsFile || saved.settingsFile === target)) return saved;
  } catch {
    // A missing or malformed backup cannot be restored safely.
  }
  return null;
}

function readSettings(target) {
  const raw = fs.readFileSync(target, "utf8");
  const settings = JSON.parse(stripBom(raw));
  if (!settings || typeof settings !== "object" || Array.isArray(settings)) {
    throw new Error("settings.json must contain a JSON object.");
  }
  return { raw, settings };
}

function buildPlatformCommand({ cacheDir, platform, execPath }) {
  if (platform === "win32") {
    const launcher = windowsLauncher(cacheDir);
    if (WIN_BAD_CHARS.test(launcher)) {
      throw new Error(`Windows launcher path contains unsupported cmd.exe characters: ${launcher}`);
    }
    const escapeBatch = (value) => value.replace(/%/g, "%%");
    const cmdBody = `@echo off\r\nsetlocal DisableDelayedExpansion\r\n"${escapeBatch(execPath)}" "${escapeBatch(TEE_SCRIPT_PATH)}"\r\n`;
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.writeFileSync(launcher, cmdBody, "utf8");
    return `call "${launcher.replace(/\\/g, "/")}"`;
  }

  if (isWsl(process.env, platform) && execPath.startsWith("/mnt/")) {
    throw new Error(`Detected Windows Node binary inside WSL (${execPath}). Please use a Linux Node/Bun binary.`);
  }
  return `${quoteShell(execPath)} ${quoteShell(TEE_SCRIPT_PATH)}`;
}

export function diagnose({
  settingsFile = getAgySettingsFile(),
  cacheFile = getCacheFile(),
  cacheDir = getCacheDir(),
  wrapperStateFile = getWrapperStateFile(),
  platform = process.platform,
} = {}) {
  const agyPath = findAgyBinary();

  let settingsStatus = "missing";
  let currentCommand = null;
  let modelProvider = null;
  if (fs.existsSync(settingsFile)) {
    try {
      const target = resolveTargetFile(settingsFile);
      const { settings: parsed } = readSettings(target);
      modelProvider = typeof parsed.modelProvider === "string" ? parsed.modelProvider : null;
      const sl = parsed.statusLine;
      if (!sl || typeof sl !== "object" || !sl.command) {
        settingsStatus = "unconfigured";
      } else {
        currentCommand = sl.command;
        const saved = readWrapperState(wrapperStateFile, target);
        settingsStatus = isOurCommand(sl.command, { cacheDir, saved, target })
          ? "installed" : "chained-candidate";
      }
    } catch {
      settingsStatus = "invalid-json";
    }
  }

  const cache = readCache(cacheFile);
  return {
    platform,
    agyPath,
    modelProvider,
    settingsFile,
    settingsStatus,
    currentCommand,
    cacheFile,
    hasCachedSnapshot: Boolean(cache.lastGood),
    lastUpdatedAt: cache.lastGood?.updatedAt || null,
    winPathSafe: platform !== "win32" || !WIN_BAD_CHARS.test(cacheDir),
    winPathHasSpace: platform === "win32" && /\s/.test(cacheDir),
  };
}

export function installStatusLine({
  settingsFile = getAgySettingsFile(),
  wrapperStateFile = getWrapperStateFile(),
  cacheDir = getCacheDir(),
  platform = process.platform,
  execPath = process.execPath,
} = {}) {
  const target = resolveTargetFile(settingsFile);
  try {
    const { raw, settings } = fs.existsSync(target) ? readSettings(target) : { settings: {} };
    const saved = readWrapperState(wrapperStateFile, target);
    const current = settings.statusLine;
    const installed = isOurCommand(current?.command, { cacheDir, saved, target });
    if (installed && !saved) {
      return { ok: false, error: "Cannot reinstall safely: the original statusLine backup is missing or invalid." };
    }

    const originalStatusLine = installed ? saved.originalStatusLine : current ?? null;
    const hadStatusLine = installed
      ? saved.hadStatusLine ?? (originalStatusLine !== null)
      : Object.hasOwn(settings, "statusLine");
    const chainedCommand = typeof originalStatusLine?.command === "string" &&
      originalStatusLine.command.trim() && originalStatusLine.enabled !== false
      ? originalStatusLine.command : null;
    const command = buildPlatformCommand({ cacheDir, platform, execPath });

    if (!installed && raw !== undefined) {
      const origBak = `${target}.${APP_DIR_NAME}.original.bak`;
      try {
        fs.writeFileSync(origBak, raw, { encoding: "utf8", flag: "wx", mode: 0o600 });
      } catch (err) {
        if (err.code !== "EEXIST") throw err;
      }
      fs.writeFileSync(`${target}.bak`, raw, { encoding: "utf8", mode: 0o600 });
    }

    atomicWriteJson(wrapperStateFile, {
      chainedCommand,
      originalStatusLine,
      hadStatusLine,
      settingsFile: target,
      installedCommand: command,
    });
    settings.statusLine = {
      ...(installed ? current : chainedCommand ? originalStatusLine : {}),
      type: "command",
      command,
      enabled: installed ? current.enabled ?? true : true,
      stack_with_default: installed ? current.stack_with_default ?? false
        : chainedCommand ? originalStatusLine.stack_with_default ?? false : true,
    };
    atomicWriteJson(target, settings);
    return { ok: true, chained: Boolean(chainedCommand), command, settingsFile: target };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

export function uninstallStatusLine({
  settingsFile = getAgySettingsFile(),
  wrapperStateFile = getWrapperStateFile(),
  cacheDir = path.dirname(wrapperStateFile),
} = {}) {
  const target = resolveTargetFile(settingsFile);
  try {
    if (!fs.existsSync(target)) return { ok: true, restored: "missing" };
    const { settings } = readSettings(target);
    const saved = readWrapperState(wrapperStateFile, target);
    if (!isOurCommand(settings.statusLine?.command, { cacheDir, saved, target })) {
      return { ok: true, restored: "untouched" };
    }
    if (!saved) {
      return { ok: false, error: "Cannot uninstall safely: the original statusLine backup is missing or invalid." };
    }

    const hadStatusLine = saved.hadStatusLine ?? (saved.originalStatusLine !== null);
    if (hadStatusLine) settings.statusLine = saved.originalStatusLine;
    else delete settings.statusLine;
    atomicWriteJson(target, settings);
    try {
      fs.unlinkSync(wrapperStateFile);
    } catch {
      // A leftover backup will be replaced on the next fresh install.
    }
    return { ok: true, restored: hadStatusLine ? "previous" : "removed" };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}
