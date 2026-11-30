import axios from "axios";
import type { PanelPluginContext } from "../types";
import { marketSettings, saveMarketSettings } from "./market_settings";
import MarketSettings from "../entity/market_settings";

export function registerMarketSettings(ctx: PanelPluginContext) {
  /** Validate the market base URL once when saving settings. Empty disables the market. */
  function normalizePluginMarketAddr(value: unknown): string {
    const raw = String(value).trim().replace(/\/+$/, "");
    if (!raw) return "";
    const invalid = () =>
      Object.assign(new Error(ctx.i18n.$t("TXT_CODE_PLUGIN_MARKET_ADDR_INVALID")), { status: 400 });
    let parsed: URL;
    try {
      parsed = new URL(raw);
    } catch {
      throw invalid();
    }
    if (
      (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
      parsed.search ||
      parsed.hash ||
      parsed.username ||
      parsed.password
    ) {
      throw invalid();
    }
    return `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, "");
  }

  const invalidRegistry = () =>
    Object.assign(new Error(ctx.i18n.$t("TXT_CODE_PLUGIN_MARKET_REGISTRY_INVALID")), {
      status: 400
    });

  /** Empty means the market default. */
  function normalizeNpmRegistry(value: unknown): string {
    const raw = String(value ?? "")
      .trim()
      .replace(/\/+$/, "");
    if (!raw) return "";
    let parsed: URL;
    try {
      parsed = new URL(raw);
    } catch {
      throw invalidRegistry();
    }
    if (
      (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
      parsed.search ||
      parsed.hash ||
      parsed.username ||
      parsed.password
    ) {
      throw invalidRegistry();
    }
    return `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, "");
  }

  type RegistryEntry = { url: string; name: string };

  function registryUrl(value: unknown): string {
    if (typeof value !== "string") return "";
    try {
      return normalizeNpmRegistry(value);
    } catch {
      return "";
    }
  }

  async function marketRegistries(addr: string): Promise<{
    registries: RegistryEntry[];
    default: string;
  }> {
    if (!addr) return { registries: [], default: "" };
    try {
      const response = await axios.get<{ registries?: unknown; default?: unknown }>(
        `${addr}/api/registries`,
        { timeout: 5000 }
      );
      const values = response.data?.registries;
      const registries = new Map<string, RegistryEntry>();
      for (const value of Array.isArray(values) ? values : []) {
        // Older markets return bare URLs; newer ones include a display name.
        const entry = typeof value === "string" ? { url: value } : value;
        if (!entry || typeof entry !== "object") continue;
        const { url: rawUrl, name } = entry as { url?: unknown; name?: unknown };
        const url = registryUrl(rawUrl);
        if (!url || registries.has(url)) continue;
        registries.set(url, { url, name: typeof name === "string" ? name : "" });
      }
      return { registries: [...registries.values()], default: registryUrl(response.data?.default) };
    } catch (error) {
      ctx.logger.warn(`Failed to read the npm sources from the plugin market: ${error}`);
      throw Object.assign(new Error(ctx.i18n.$t("TXT_CODE_PLUGIN_MARKET_UNREACHABLE")), {
        status: 502
      });
    }
  }

  function registryOptions(registries: RegistryEntry[], current: string) {
    const options = registries.map((entry) => ({
      value: entry.url,
      label: entry.name || entry.url
    }));
    // Render saved sources before options arrive and when the market is unavailable.
    if (current && !options.some((item) => item.value === current))
      options.push({ value: current, label: current });
    return options;
  }

  async function loadRegistryOptions(key: string) {
    if (key !== "npmRegistry") return null;
    const { pluginMarketAddr: addr, npmRegistry: previous = "" } = marketSettings();
    const { registries, default: marketDefault } = await marketRegistries(addr);
    return ctx.plugins.runExclusive(async () => {
      const settings = marketSettings();
      if (settings.pluginMarketAddr !== addr) return null;
      let current = settings.npmRegistry ?? "";
      if (current === previous) {
        const urls = registries.map((entry) => entry.url);
        const selected =
          [registryUrl(current), marketDefault].find((url) => urls.includes(url)) ??
          urls[0] ??
          current;
        if (selected !== current) {
          try {
            await saveMarketSettings(ctx, { ...settings, npmRegistry: selected });
            current = selected;
          } catch (error) {
            ctx.logger.warn(`Failed to save the selected plugin source: ${error}`);
          }
        }
      }
      return { options: registryOptions(registries, current), value: current };
    });
  }

  async function writeMarketSettings(values: Record<string, unknown>) {
    const settings = marketSettings();
    const next = { ...settings };
    // Validate only changed URLs so legacy values cannot block unrelated settings.
    if (values.pluginMarketAddr != null && values.pluginMarketAddr !== settings.pluginMarketAddr)
      next.pluginMarketAddr = normalizePluginMarketAddr(values.pluginMarketAddr);
    if (values.npmRegistry !== undefined && values.npmRegistry !== settings.npmRegistry) {
      next.npmRegistry = normalizeNpmRegistry(values.npmRegistry);
      if (next.npmRegistry && next.npmRegistry !== registryUrl(settings.npmRegistry)) {
        const { registries } = await marketRegistries(settings.pluginMarketAddr);
        if (!registries.some((entry) => entry.url === next.npmRegistry)) throw invalidRegistry();
      }
    }
    await saveMarketSettings(ctx, next);
  }

  ctx.settingsForm.declare({
    defaults: () => ({ ...new MarketSettings() }),
    fields: () => [
      {
        key: "pluginMarketAddr",
        type: "string",
        title: ctx.i18n.$t("TXT_CODE_PLUGIN_MARKET_ADDR"),
        description: ctx.i18n.$t("TXT_CODE_PLUGIN_MARKET_ADDR_DESC")
      },
      {
        key: "npmRegistry",
        type: "select",
        title: ctx.i18n.$t("TXT_CODE_PLUGIN_MARKET_REGISTRY"),
        asyncOptions: true,
        options: registryOptions([], marketSettings().npmRegistry ?? "")
      }
    ],
    loadOptions: loadRegistryOptions,
    read: () => ({ ...marketSettings() }),
    write: writeMarketSettings
  });
}
