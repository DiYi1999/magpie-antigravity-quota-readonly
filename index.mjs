import { PROVIDER_ID, PROVIDER_NAME, readUsageForMagpie } from "./lib/usage.mjs";

export const MagpieAntigravityQuotaReadOnlyPlugin = async () => ({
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
    methods: [
      {
        type: "api",
        label: "Local cache tag or file path (No Google OAuth)",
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
    usage: async (getAuth) => readUsageForMagpie(getAuth),
  },
  "provider.models": async () => ({}),
});
