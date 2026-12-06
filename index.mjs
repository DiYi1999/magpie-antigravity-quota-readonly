import { PROVIDER_ID, PROVIDER_NAME, readUsageForMagpie } from "./lib/usage.mjs";
import { getStatusLineState, installStatusLine, uninstallStatusLine } from "./lib/statusline-setup.mjs";
import { getLocale, messages, methodLabel } from "./lib/i18n.mjs";

const locale = getLocale();
const text = messages(locale);
const collectionActions = {
  enable: { id: "enable", label: text.enable },
  restore: { id: "restore", label: text.restore },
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
    methods: [
      {
        type: "api",
        ...methodLabel("activate"),
        keyless: true,
        authorize: async () => ({ type: "success", key: "local" }),
      },
      {
        type: "api",
        ...methodLabel("customCache"),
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
      const usage = await readUsageForMagpie(getAuth, { locale });
      if (!magpie?.cardActions) return usage;
      const state = getStatusLineState();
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
      if (id !== "enable" && id !== "restore") throw new Error(text.unknownAction);
      const result = id === "enable" ? installStatusLine() : uninstallStatusLine();
      if (!result.ok) throw new Error(result.error);
      if (id === "enable") return { message: text.enabled };
      return { message: result.restored === "untouched" ? text.kept : text.restored };
    },
  },
  "provider.models": async () => ({}),
});
