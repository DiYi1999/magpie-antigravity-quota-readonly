import { PROVIDER_ID, PROVIDER_NAME, readUsageForMagpie } from "./lib/usage.mjs";
import { getStatusLineState, installStatusLine, uninstallStatusLine } from "./lib/statusline-setup.mjs";
import { localizedText, messages } from "./lib/i18n.mjs";

const languageOption = "chinese-usage";
const usageLocale = (magpie) => magpie?.option?.(PROVIDER_ID, languageOption) === true ? "zh" : "en";
const collectionActions = {
  enable: { id: "enable", ...localizedText("enable") },
  restore: { id: "restore", ...localizedText("restore") },
};

export const MagpieAntigravityQuotaReadOnlyPlugin = async ({ magpie } = {}) => ({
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
    options: [{
      key: languageOption,
      ...localizedText("chineseUsage"),
      ...localizedText("chineseUsageHelp", "description"),
      placement: "top",
    }],
    methods: [
      {
        type: "api",
        ...localizedText("activate"),
        keyless: true,
        authorize: async () => ({ type: "success", key: "local" }),
      },
      {
        type: "api",
        ...localizedText("customCache"),
        placeholder: "local",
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
      // The backend hook is shared across windows and receives no UI language.
      const locale = usageLocale(magpie);
      const text = messages(locale);
      const usage = await readUsageForMagpie(getAuth, { locale });
      if (!magpie?.cardActions) return usage;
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
        actions: [state.canRestore ? collectionActions.restore : collectionActions.enable],
      };
    },
    action: async (_getAuth, _provider, { id }) => {
      const locale = usageLocale(magpie);
      const text = messages(locale);
      if (id !== "enable" && id !== "restore") throw new Error(text.unknownAction);
      const result = id === "enable" ? installStatusLine({ locale }) : uninstallStatusLine({ locale });
      if (!result.ok) throw new Error(result.error);
      const key = id === "enable" ? "enabled" : result.restored === "untouched" ? "kept" : "restored";
      return localizedText(key, "message");
    },
  },
  "provider.models": async () => ({}),
});
