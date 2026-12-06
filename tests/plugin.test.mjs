import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { PassThrough } from "node:stream";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import * as entry from "../index.mjs";
import { PROVIDER_ID, PROVIDER_NAME, readUsageForMagpie, resolveCacheFileFromAuth } from "../lib/usage.mjs";
import { APP_DIR_NAME } from "../lib/paths.mjs";
import { extractSnapshot, saveSnapshot, formatMagpieUsage, importManualJson } from "../lib/cache.mjs";
import { installStatusLine, uninstallStatusLine } from "../lib/statusline-setup.mjs";
import { readCompleteJson } from "../bin/statusline-tee.mjs";

function makeTempDir(t) {
  const projectRoot = fs.realpathSync(fileURLToPath(new URL("../", import.meta.url)));
  const fixtureRoot = path.join(projectRoot, ".venv");
  fs.mkdirSync(fixtureRoot, { recursive: true });
  assert.equal(fs.realpathSync(fixtureRoot), fixtureRoot, "Fixture root must stay inside the project");
  const dir = fs.mkdtempSync(path.join(fixtureRoot, "quota-test-"));
  t.after(() => {
    assert.equal(fs.realpathSync(dir), dir, "Fixture directory must stay inside the project");
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

test("01. Entrypoint exports ONLY one OpenCode v1 async plugin function & unified identifiers", async () => {
  const pkg = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(pkg.name, "magpie-antigravity-quota-readonly");
  assert.equal(PROVIDER_ID, "magpie-antigravity-quota-readonly");
  assert.equal(APP_DIR_NAME, "magpie-antigravity-quota-readonly");

  const exportedFns = Object.entries(entry).filter(([, v]) => typeof v === "function");
  assert.equal(exportedFns.length, 1, "index.mjs must export exactly ONE plugin function");
  assert.notEqual(PROVIDER_ID, "agy-cli");

  const [, pluginFn] = exportedFns[0];
  const hooks = await pluginFn();

  // config hook registers provider display name with empty models map
  const cfg = {};
  await hooks.config(cfg);
  assert.equal(cfg.provider[PROVIDER_ID].name, PROVIDER_NAME);
  assert.deepEqual(cfg.provider[PROVIDER_ID].models, {});

  // provider.models hook returns empty map
  assert.deepEqual(await hooks["provider.models"](), {});

  // auth contract: local api method, keepAlive false, loader blocks any inference fetch
  assert.equal(hooks.auth.provider, PROVIDER_ID);
  assert.equal(hooks.auth.keepAlive, false);
  assert.equal(hooks.auth.methods[0].type, "api");
  const loaded = await hooks.auth.loader();
  await assert.rejects(() => loaded.fetch(), /magpie-antigravity-quota-readonly/i);
});

test("02. Maps local statusLine snapshot to Magpie native Usage windows & strips PII", async (t) => {
  const tmp = makeTempDir(t);
  const cacheFile = path.join(tmp, "quota-cache.json");

  const payload = {
    version: "1.5.22",
    plan_tier: "Google AI Pro",
    email: "private@example.com",
    session_id: "sess-secret",
    cwd: "/secret/project",
    quota: {
      "gemini-5h": { remaining_fraction: 0.6, reset_time: "2099-12-10T10:00:00Z" },
      "gemini-weekly": { remaining_fraction: 0.0000769, reset_time: "2099-12-15T08:00:00Z" },
      "3p-5h": { remaining_fraction: 1.0, reset_time: "1970-01-01T00:00:00Z" },
      "dirty": { remaining_fraction: 0.4, reset_time: "0001-01-01T00:00:00Z" },
    },
  };

  const snap = extractSnapshot(payload, "statusline");
  saveSnapshot(snap, { cacheFile });

  const diskRaw = fs.readFileSync(cacheFile, "utf8");
  assert.doesNotMatch(diskRaw, /private@example\.com|sess-secret|secret\/project/);

  const usage = await readUsageForMagpie(async () => ({ type: "api", key: cacheFile }));
  assert.equal(usage.plan, "Google AI Pro");
  assert.equal(usage.signIn, undefined);
  assert.equal(usage.windows.length, 3);

  const g5 = usage.windows.find((w) => w.name === "Gemini 5h");
  assert.equal(g5.used, 40);
  assert.equal(g5.span, 18000);
  assert.equal(g5.resetsAt, "2099-12-10T10:00:00.000Z");

  const gw = usage.windows.find((w) => w.name === "Gemini Weekly");
  assert.equal(gw.used, 99.99, "Tiny positive remainder must not round to 100%");
  assert.equal(gw.span, 604800);

  const tp5 = usage.windows.find((w) => w.name === "3P 5h");
  assert.equal(tp5.used, 0);
  assert.equal(tp5.resetsAt, undefined, "Sentinel timestamp must not set resetsAt");
  assert.equal(tp5.display, "未使用");
});

test("03. Option C manual JSON import handles UTF-8 BOM & leading log noise", (t) => {
  const tmp = makeTempDir(t);
  const cacheFile = path.join(tmp, "quota-cache.json");
  const sample = "\uFEFFinfo: reading usage...\n" + JSON.stringify({
    command: {
      data: {
        plan_name: "Google AI Ultra",
        groups: [
          { id: "gemini-5h", remaining_fraction: 0.85, reset_time: "2099-12-10T10:00:00Z" },
        ],
      },
    },
  });
  const res = importManualJson(sample, { cacheFile });
  assert.equal(res.ok, true);
  const formatted = formatMagpieUsage(res.state);
  assert.equal(formatted.plan, "Google AI Ultra");
  assert.equal(formatted.windows[0].used, 15);
});

test("04. statusline-tee handles non-closing stdin (#698) and nested guard", async () => {
  const pt = new PassThrough();
  const p = readCompleteJson(pt, 1500);
  pt.write('{"quota":{"gemini-5h":{"remaining_fraction":0.75}}}');
  const out = await p;
  assert.equal(JSON.parse(out).quota["gemini-5h"].remaining_fraction, 0.75);

  const teePath = fileURLToPath(new URL("../bin/statusline-tee.mjs", import.meta.url));
  const nested = spawnSync(process.execPath, [teePath], {
    env: { ...process.env, MAGPIE_ANTIGRAVITY_QUOTA_READONLY_NESTED: "1" },
    input: '{"quota":{}}',
    timeout: 2000,
  });
  assert.equal(nested.status, 0);
});

test("05. statusLine install/uninstall chains existing HUD and restores cleanly", (t) => {
  const tmp = makeTempDir(t);
  const settingsFile = path.join(tmp, "settings.json");
  const wrapperStateFile = path.join(tmp, "wrapper-state.json");
  fs.writeFileSync(
    settingsFile,
    JSON.stringify({ statusLine: { type: "command", command: "agy-hud", enabled: true } })
  );

  const inst = installStatusLine({ settingsFile, wrapperStateFile, cacheDir: tmp });
  assert.equal(inst.ok, true);
  assert.equal(inst.chained, true);
  assert.ok(fs.existsSync(`${settingsFile}.magpie-antigravity-quota-readonly.original.bak`));

  const uninst = uninstallStatusLine({ settingsFile, wrapperStateFile });
  assert.equal(uninst.ok, true);
  assert.equal(uninst.restored, "previous");
  const restored = JSON.parse(fs.readFileSync(settingsFile, "utf8"));
  assert.equal(restored.statusLine.command, "agy-hud");
});


test("06. A missing custom cache never falls back to the default snapshot", async (t) => {
  const cacheFile = path.join(makeTempDir(t), "missing.json");
  assert.equal(resolveCacheFileFromAuth({ key: cacheFile }), cacheFile);
  const usage = await readUsageForMagpie(async () => ({ type: "api", key: cacheFile }));
  assert.deepEqual(usage.windows, []);
  assert.match(usage.user, /Waiting for agy/);
  if (process.platform === "win32") {
    const unc = await readUsageForMagpie(async () => ({ key: "\\\\quota-test\\share\\cache.json" }));
    assert.match(unc.error, /local quota cache/);
  }
});

test("07. Relative reset times, amount-only quotas and disabled updates are shown correctly", (t) => {
  const cacheFile = path.join(makeTempDir(t), "quota-cache.json");
  const before = Date.now();
  saveSnapshot(extractSnapshot({ quota: {
    "gemini-5h": { remaining_fraction: 0.5, reset_in_seconds: 120 },
    "3p-weekly": { remaining_amount: 120 },
    "gemini-weekly": { remaining_fraction: 0.6 },
  } }), { cacheFile });
  const state = saveSnapshot(extractSnapshot({ quota: {
    "gemini-weekly": { disabled: true },
  } }), { cacheFile });
  const { windows } = formatMagpieUsage(state);
  assert.deepEqual(windows.map((win) => win.name), ["Gemini 5h", "3P Weekly"]);
  assert.ok(Date.parse(windows[0].resetsAt) >= before + 120000);
  assert.equal(windows[1].used, undefined);
  assert.match(windows[1].display, /120/);
  assert.deepEqual(formatMagpieUsage({ lastGood: { updatedAt: "invalid", buckets: { bad: null } } }).windows, []);

  for (const [plan_tier, id] of [["Pro", "gemini-5h"], ["Ultra", "gemini-weekly"]]) {
    saveSnapshot(extractSnapshot({ plan_tier, quota: { [id]: { remaining_fraction: 0.5 } } }), { cacheFile });
  }
  const latest = JSON.parse(fs.readFileSync(cacheFile, "utf8"));
  assert.deepEqual(Object.keys(latest.lastGood.buckets), ["gemini-weekly"]);
});

test("08. Reinstall preserves HUD settings and uninstall restores boolean, null and disabled settings", (t) => {
  const dir = makeTempDir(t);
  const settingsFile = path.join(dir, "settings.json");
  const wrapperStateFile = path.join(dir, "wrapper-state.json");
  const options = { settingsFile, wrapperStateFile, cacheDir: dir };
  for (const statusLine of [false, null,
    { command: "agy-hud", enabled: false, padding: 2 },
    { command: "agy-hud --label magpie-antigravity-quota-readonly", padding: 2, stack_with_default: true },
  ]) {
    fs.writeFileSync(settingsFile, JSON.stringify({ statusLine, other: true }));
    const expectedChained = Boolean(statusLine?.command && statusLine.enabled !== false);
    assert.equal(installStatusLine(options).chained, expectedChained);
    const first = JSON.parse(fs.readFileSync(settingsFile, "utf8")).statusLine;
    if (expectedChained) assert.equal(first.padding, 2);
    assert.equal(installStatusLine(options).chained, expectedChained);
    assert.deepEqual(JSON.parse(fs.readFileSync(settingsFile, "utf8")).statusLine, first);
    assert.equal(uninstallStatusLine(options).restored, "previous");
    assert.deepEqual(JSON.parse(fs.readFileSync(settingsFile, "utf8")), { statusLine, other: true });
  }

  assert.equal(installStatusLine(options).ok, true);
  fs.unlinkSync(wrapperStateFile);
  const installed = fs.readFileSync(settingsFile, "utf8");
  assert.equal(uninstallStatusLine(options).ok, false);
  assert.equal(fs.readFileSync(settingsFile, "utf8"), installed);
  fs.writeFileSync(settingsFile, "[]");
  assert.equal(installStatusLine(options).ok, false);
  assert.equal(fs.readFileSync(settingsFile, "utf8"), "[]");
});

test("09. Installed launcher and quoted HUD command work through the platform shell", (t) => {
  const parent = makeTempDir(t);
  const dir = path.join(parent, "cache with spaces");
  fs.mkdirSync(dir);
  const settingsFile = path.join(dir, "settings.json");
  const wrapperStateFile = path.join(dir, "wrapper-state.json");
  const hud = path.join(dir, "fake hud.mjs");
  fs.writeFileSync(hud, 'import fs from "node:fs";\nconst input = JSON.parse(fs.readFileSync(0, "utf8"));\nconsole.log("HUD " + input.quota["gemini-5h"].remaining_fraction);\n');
  const isWin = process.platform === "win32";
  const quote = (value) => isWin ? '"' + value + '"' : "'" + value.replace(/'/g, "'\\''") + "'";
  fs.writeFileSync(settingsFile, JSON.stringify({ statusLine: { command: [process.execPath, hud].map(quote).join(" ") } }));
  const installed = installStatusLine({ settingsFile, wrapperStateFile, cacheDir: dir });
  assert.equal(installed.ok, true, installed.error);
  const opts = {
    cwd: dir,
    env: { ...process.env, MAGPIE_ANTIGRAVITY_QUOTA_READONLY_CACHE_DIR: dir,
      MAGPIE_ANTIGRAVITY_QUOTA_READONLY_NESTED: "0", AGY_HUD_NESTED: "0" },
    input: '{"quota":{"gemini-5h":{"remaining_fraction":0.6}}}',
    encoding: "utf8", timeout: 5000, windowsVerbatimArguments: isWin, windowsHide: true,
  };
  const run = isWin
    ? spawnSync("cmd.exe", ["/d", "/c", installed.command], opts)
    : spawnSync("/bin/sh", ["-c", installed.command], opts);
  assert.equal(run.status, 0, run.error?.message || run.stderr);
  assert.equal(run.stdout.trim(), "HUD 0.6");
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, "quota-cache.json"), "utf8")).lastGood.buckets["gemini-5h"].remainingFraction, 0.6);
});
