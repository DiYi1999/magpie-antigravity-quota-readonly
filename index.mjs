import { PROVIDER_ID, PROVIDER_NAME, readUsageForMagpie } from "./lib/usage.mjs";
import { getStatusLineState, installStatusLine, uninstallStatusLine } from "./lib/statusline-setup.mjs";
import { getSystemLocale, localizedText, messages } from "./lib/i18n.mjs";
import { createQuotaSources } from "./lib/sources.mjs";
import { prepareCacheLocation, savedCacheLocation } from "./lib/cache-location.mjs";
import { watchQuotaSync } from "./lib/quota-sync.mjs";
import {
  DEFAULT_CHECK_MINUTES, parseCheckMinutes, parseWebDavConfig, readHookWebDav, sameWebDavConfig, syncWebDav,
  webDavConfigFromAuth, webDavCredentials, writeHookWebDav,
} from "./lib/webdav.mjs";

async function readAuth(getAuth) {
  try {
    return await getAuth?.();
  } catch {
    return null;
  }
}

export const MagpieAntigravityQuotaReadOnlyPlugin = async ({ client, magpie } = {}) => {
  const locale = await getSystemLocale();
  const text = messages(locale);
  const sources = createQuotaSources();
  // Older Magpie renderers read only the plain label.
  const collectionAction = (id) => ({ id, ...localizedText(id, "label", locale) });
  let autoProvisioned = false;
  let activeSync = null;
  let activeCacheFile = null;
  let stopSync;
  let verifyAuth;
  let canReadStored = typeof client?.auth?.lock === "function";
  const authPath = { path: { id: PROVIDER_ID } };
  const changeWebDavUpload = (config) => {
    try {
      writeHookWebDav(config);
      return null;
    } catch {
      return text.webDavSetupFailed;
    }
  };
  const connectExistingCli = (config, cacheFile) => {
    const sameConnection = sameWebDavConfig(config, readHookWebDav());
    if (sameConnection && !cacheFile) return null;
    const result = installStatusLine({ locale, webDav: true, existingOnly: true, cacheFile: cacheFile ?? undefined });
    if (!result.ok) return result.error;
    if (result.skipped) return changeWebDavUpload(null);
    return sameConnection ? null : changeWebDavUpload(config);
  };
  const selectSync = (config, readCurrent, cacheFile = activeCacheFile) => {
    if (sameWebDavConfig(activeSync, config) && activeCacheFile === cacheFile &&
        activeSync?.checkMinutes === config?.checkMinutes) {
      if (readCurrent) verifyAuth = readCurrent;
      return;
    }
    stopSync?.();
    activeSync = config;
    activeCacheFile = cacheFile;
    verifyAuth = readCurrent;
    stopSync = config ? watchQuotaSync(config, {
      sources, cacheFile,
      verify: async () => {
        let checked = false;
        let current;
        if (canReadStored) {
          await client.auth.lock(authPath, (stored) => {
            checked = true;
            current = stored;
          });
          canReadStored = checked;
        }
        if (!checked && verifyAuth) {
          current = await verifyAuth();
          checked = true;
        }
        if (!sameWebDavConfig(activeSync, config)) return false;
        if (!checked) return true;
        const stored = webDavConfigFromAuth(current);
        if (sameWebDavConfig(config, stored)) {
          const currentCache = savedCacheLocation(current);
          if (stored.checkMinutes === config.checkMinutes && currentCache === cacheFile) return true;
          selectSync(stored, verifyAuth, currentCache);
          return false;
        }
        selectSync(null);
        if (sameWebDavConfig(config, readHookWebDav())) changeWebDavUpload(null);
        return false;
      },
    }) : undefined;
  };
  const cacheCredentials = (credentials, file) => file
    ? { ...credentials, metadata: { ...credentials.metadata, quotaCacheFile: file } }
    : credentials;
  const activate = (cacheFile) => {
    // Older hosts without card actions cannot restore settings from the card.
    if (magpie?.cardActions || cacheFile || activeCacheFile) {
      const result = installStatusLine({ locale, cacheFile, existingOnly: !magpie?.cardActions });
      if (!result.ok) return { type: "failed", error: result.error };
    }
    const error = changeWebDavUpload(null);
    if (error) return { type: "failed", error };
    selectSync(null, undefined, cacheFile);
    return { type: "success", ...cacheCredentials({ key: "local" }, cacheFile) };
  };
  return {
    config: async (cfg) => {
      cfg.provider ??= {};
      cfg.provider[PROVIDER_ID] ??= {
        name: PROVIDER_NAME,
        npm: "@ai-sdk/openai-compatible",
        api: "http://127.0.0.1:0",
        models: {},
      };
      // Only use hosts that can inspect the existing account under their auth lock.
      if (canReadStored) {
        try {
          let checked = false;
          let config;
          let cacheFile = null;
          await client.auth.lock(authPath, async (stored) => {
            checked = true;
            config = webDavConfigFromAuth(stored);
            cacheFile = savedCacheLocation(stored);
            if (stored || autoProvisioned || typeof client.auth.set !== "function") return;
            await client.auth.set({ ...authPath, body: { type: "api", key: "local" } });
            autoProvisioned = true;
          });
          canReadStored = checked;
          if (checked) {
            if (config) connectExistingCli(config, cacheFile);
            else if (readHookWebDav()) changeWebDavUpload(null);
            selectSync(config, undefined, cacheFile);
          }
        } catch {
          // A host that cannot persist the local marker still offers diagnostics.
        }
      }
    },
    auth: {
      provider: PROVIDER_ID,
      keepAlive: false,
      single: true,
      methods: [
        {
          type: "api",
          ...localizedText("activate"),
          keyless: true,
          authorize: async (_inputs, { signal } = {}) =>
            signal?.aborted ? { type: "failed" } : activate(null),
        },
        {
          type: "api",
          ...localizedText("customCache", "label", locale),
          keyless: true,
          prompts: [{ type: "text", key: "path", ...localizedText("cachePathPrompt", "message", locale),
            placeholder: process.platform === "win32" ? "D:/quota" : "~/quota" }],
          authorize: async (inputs, { signal } = {}) => {
            if (signal?.aborted) return { type: "failed" };
            if (inputs?.path?.trim() === "local") return activate(null);
            try {
              const file = prepareCacheLocation(inputs?.path);
              return file ? activate(file) : { type: "failed", error: text.chooseLocal };
            } catch (error) {
              const message = error.code === "INVALID_QUOTA_CACHE" ? text.invalidQuotaCache : text.quotaCacheWriteFailed;
              return { type: "failed", error: message };
            }
          },
        },
        {
          type: "api",
          ...localizedText("enableWebDav", "label", locale),
          keyless: true,
          prompts: [
            { type: "text", key: "folder", ...localizedText("webDavFolder", "message", locale), placeholder: "https://dav.example.com/antigravity/" },
            { type: "text", key: "username", ...localizedText("webDavUsername", "message", locale) },
            { type: "password", key: "password", ...localizedText("webDavPassword", "message", locale) },
            { type: "text", key: "checkMinutes", ...localizedText("webDavCheckMinutes", "message", locale),
              placeholder: String(DEFAULT_CHECK_MINUTES),
              validate: value => parseCheckMinutes(value) === null ? text.webDavCheckInvalid : undefined },
          ],
          authorize: async (inputs, { signal } = {}) => {
            if (parseCheckMinutes(inputs?.checkMinutes) === null) return { type: "failed", error: text.webDavCheckInvalid };
            const config = parseWebDavConfig(inputs);
            if (!config) return { type: "failed", error: text.webDavInvalid };
            try {
              await syncWebDav(config, null, { signal, verifyFolder: true });
            } catch {
              return { type: "failed", error: text.webDavConnectFailed };
            }
            if (signal?.aborted) return { type: "failed" };
            const cacheFile = activeCacheFile ?? getStatusLineState({ locale }).cacheFile ?? null;
            const error = connectExistingCli(config, cacheFile);
            if (error) return { type: "failed", error };
            selectSync(config, undefined, cacheFile);
            return { type: "success", ...cacheCredentials(webDavCredentials(config), cacheFile) };
          },
        },
        {
          type: "api",
          ...localizedText("activateDesktop"),
          keyless: true,
          authorize: async (_inputs, { signal } = {}) => {
            if (signal?.aborted) return { type: "failed" };
            const { reading, status } = sources.desktop();
            if (!reading || reading.cached) return { type: "failed", error: text[status] };
            if (activeSync) return { type: "success", ...cacheCredentials(webDavCredentials(activeSync), activeCacheFile) };
            const error = changeWebDavUpload(null);
            if (!error) selectSync(null);
            return error ? { type: "failed", error } : { type: "success", ...cacheCredentials({ key: "local" }, activeCacheFile) };
          },
        },
      ],
      loader: async (getAuth) => {
        const auth = await readAuth(getAuth);
        selectSync(webDavConfigFromAuth(auth), getAuth, savedCacheLocation(auth));
        return {
          fetch: async () => {
            throw new Error(
              "magpie-antigravity-quota-readonly is strictly read-only and does not proxy model requests."
            );
          },
        };
      },
      usage: async (getAuth) => {
        const auth = await readAuth(getAuth);
        const config = webDavConfigFromAuth(auth);
        selectSync(config, getAuth, savedCacheLocation(auth));
        const usage = await readUsageForMagpie(() => auth, { locale, sources });
        if (!magpie?.cardActions) return usage;
        const state = getStatusLineState({ locale });
        if (state.error) {
          usage.windows.push({ name: text.settingsNote, display: state.error, aside: true });
          return usage;
        }
        const waiting = usage.windows.find((window) => window.display === text.waiting);
        if (waiting && state.capture) waiting.display = text.capture[state.capture];
        if (usage.windows.some(window => window.display === text.waitingSources) &&
            state.capture && state.capture !== "saved") {
          usage.windows.push({ name: text.cliSnapshot, display: text.capture[state.capture], aside: true });
        }
        const actions = state.retained
          ? state.matchesInstalled ? [collectionAction("enable"), collectionAction("restore")]
            : state.canCleanup ? [{ ...collectionAction("cleanup"), ...localizedText("cleanupConfirm", "confirm", locale) }] : []
          : [collectionAction(state.canRestore ? "restore" : "enable")];
        return {
          ...usage,
          windows: [
            ...(state.retained ? [{ name: text.collection, display: text.retained, aside: true }]
              : state.canRestore ? [] : [{ name: text.collection, display: text.inactive, aside: true }]),
            ...usage.windows,
            { name: text.settingsNote, display: text.settingsHelp, aside: true },
            { name: text.scopeNote, display: config ? text.webDavScopeHelp : text.scopeHelp, aside: true },
          ],
          actions,
        };
      },
      action: async (getAuth, _provider, { id }) => {
        if (!["enable", "restore", "cleanup"].includes(id)) throw new Error(text.unknownAction);
        const auth = id === "enable" ? await readAuth(getAuth) : null;
        const config = webDavConfigFromAuth(auth);
        const cacheFile = savedCacheLocation(auth);
        const result = id === "enable"
          ? installStatusLine({ locale, webDav: Boolean(config), cacheFile })
          : uninstallStatusLine({ locale, cleanupRetained: id === "cleanup" });
        if (!result.ok) throw new Error(result.error);
        if (config) {
          const error = changeWebDavUpload(config);
          if (error) throw new Error(error);
        }
        const key = id === "enable" ? "enabled" : result.restored === "retained" ? "retained"
          : id === "cleanup" ? "cleaned" : result.restored === "untouched" ? "kept" : "restored";
        return localizedText(key, "message", locale);
      },
    },
    provider: {
      id: PROVIDER_ID,
      models: async (_provider, { auth } = {}) => {
        if (auth) selectSync(webDavConfigFromAuth(auth), undefined, savedCacheLocation(auth));
        return {};
      },
    },
    "provider.models": async () => ({}),
  };
};
