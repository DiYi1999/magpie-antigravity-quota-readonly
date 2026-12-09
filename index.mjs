import { PROVIDER_ID, PROVIDER_NAME, readUsageForMagpie } from "./lib/usage.mjs";
import { getStatusLineState, installStatusLine, uninstallStatusLine } from "./lib/statusline-setup.mjs";
import { getSystemLocale, localizedText, messages } from "./lib/i18n.mjs";
import { DESKTOP_KEY } from "./lib/powertools.mjs";

export const MagpieAntigravityQuotaReadOnlyPlugin = async ({ magpie } = {}) => {
  const locale = await getSystemLocale();
  const text = messages(locale);
  // Older Magpie renderers read only the plain label.
  const collectionAction = (id) => ({ id, ...localizedText(id, "label", locale) });
  const activate = (credentials) => async (_inputs, { signal } = {}) => {
    if (signal?.aborted) return { type: "failed" };
    // Older hosts without card actions cannot restore settings from the card.
    if (magpie?.cardActions) {
      const result = installStatusLine({ locale });
      if (!result.ok) return { type: "failed", error: result.error };
    }
    return { type: "success", ...credentials };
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
          authorize: activate({ key: "local" }),
        },
        {
          type: "api",
          ...localizedText("customCache"),
          placeholder: "local",
          // Magpie saves the path entered in its API-key field.
          authorize: activate(),
        },
        {
          type: "api",
          ...localizedText("activateDesktop"),
          keyless: true,
          authorize: async () => ({ type: "success", key: DESKTOP_KEY }),
        },
      ],
      loader: async () => ({
        fetch: async () => {
          throw new Error(
            "magpie-antigravity-quota-readonly is strictly read-only and does not proxy model requests."
          );
        },
      }),
      usage: async (getAuth) => {
        const usage = await readUsageForMagpie(getAuth, { locale });
        if (!magpie?.cardActions || usage.user === DESKTOP_KEY) return usage;
        const state = getStatusLineState({ locale });
        if (state.error) return { ...usage, error: state.error };
        const waiting = usage.windows.find((window) => window.display === text.waiting);
        if (waiting && state.capture) waiting.display = text.capture[state.capture];
        return {
          ...usage,
          windows: [
            ...(state.canRestore ? [] : [{ name: text.collection, display: text.inactive, aside: true }]),
            ...usage.windows,
            { name: text.settingsNote, display: text.settingsHelp, aside: true },
            { name: text.scopeNote, display: text.scopeHelp, aside: true },
          ],
          actions: [collectionAction(state.canRestore ? "restore" : "enable")],
        };
      },
      action: async (_getAuth, _provider, { id }) => {
        if (id !== "enable" && id !== "restore") throw new Error(text.unknownAction);
        const result = id === "enable" ? installStatusLine({ locale }) : uninstallStatusLine({ locale });
        if (!result.ok) throw new Error(result.error);
        const key = id === "enable" ? "enabled" : result.restored === "untouched" ? "kept" : "restored";
        return localizedText(key, "message", locale);
      },
    },
    "provider.models": async () => ({}),
  };
};
