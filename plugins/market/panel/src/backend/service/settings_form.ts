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

  /** Empty means the market default; otherwise require an http(s) registry root. */
  function normalizeNpmRegistry(value: unknown): string {
    const raw = String(value ?? "")
      .trim()
      .replace(/\/+$/, "");
    if (!raw) return "";
    const invalid = () =>
      Object.assign(new Error(ctx.i18n.$t("TXT_CODE_PLUGIN_MARKET_REGISTRY_INVALID")), {
        status: 400
      });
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

  type RegistryEntry = { url: string; name: string };

  async function marketRegistries(): Promise<{
    ok: boolean;
    registries: RegistryEntry[];
    default: string;
  }> {
    const addr = marketSettings().pluginMarketAddr;
    if (!addr) return { ok: false, registries: [], default: "" };
    try {
      const response = await axios.get<{ registries?: unknown; default?: unknown }>(
        `${addr}/api/registries`,
        { timeout: 5000 }
      );
      const values = response.data?.registries;
      const registries: RegistryEntry[] = [];
      for (const value of Array.isArray(values) ? values : []) {
        // Older markets return bare URLs; newer ones include a display name.
        if (typeof value === "string") {
          if (!registries.some((entry) => entry.url === value))
            registries.push({ url: value, name: "" });
          continue;
        }
        if (!value || typeof value !== "object") continue;
        const url = (value as { url?: unknown }).url;
        const name = (value as { name?: unknown }).name;
        if (typeof url !== "string" || registries.some((entry) => entry.url === url)) continue;
        registries.push({ url, name: typeof name === "string" ? name : "" });
      }
      const marketDefault = typeof response.data?.default === "string" ? response.data.default : "";
      return { ok: true, registries, default: marketDefault };
    } catch (error) {
      ctx.logger.warn(`Failed to read the npm sources from the plugin market: ${error}`);
      return { ok: false, registries: [], default: "" };
    }
  }

  /** Keep an explicit choice; otherwise follow the market's default source. */
  function selectRegistry(registries: RegistryEntry[], marketDefault: string): string {
    const current = marketSettings().npmRegistry ?? "";
    if (registries.some((entry) => entry.url === current)) return current;
    if (marketDefault && registries.some((entry) => entry.url === marketDefault))
      return marketDefault;
    return registries[0]?.url ?? "";
  }

  function buildFields(registries: RegistryEntry[]) {
    const current = marketSettings().npmRegistry ?? "";
    const options = registries.map((entry) => ({
      value: entry.url,
      label: entry.name || entry.url
    }));
    // Keep a stored value visible while the market is unreachable.
    if (current && !options.some((item) => item.value === current))
      options.push({ value: current, label: current });
    return [
      {
        key: "pluginMarketAddr",
        type: "string" as const,
        title: ctx.i18n.$t("TXT_CODE_PLUGIN_MARKET_ADDR"),
        description: ctx.i18n.$t("TXT_CODE_PLUGIN_MARKET_ADDR_DESC")
      },
      {
        key: "npmRegistry",
        type: "select" as const,
        title: ctx.i18n.$t("TXT_CODE_PLUGIN_MARKET_REGISTRY"),
        options
      }
    ];
  }

  /** Auto-select the market default when the source list changes. */
  async function loadMarketFields() {
    const { ok, registries, default: marketDefault } = await marketRegistries();
    if (ok) {
      const selected = selectRegistry(registries, marketDefault);
      const settings = marketSettings();
      if ((settings.npmRegistry ?? "") !== selected) {
        settings.npmRegistry = selected;
        try {
          await saveMarketSettings(ctx);
        } catch (error) {
          ctx.logger.warn(`Failed to save the selected plugin source: ${error}`);
        }
      }
    }
    return buildFields(registries);
  }

  async function writeMarketSettings(values: Record<string, unknown>) {
    const settings = marketSettings();
    // Validate only changed URLs so legacy values cannot block unrelated settings.
    if (values.pluginMarketAddr != null && values.pluginMarketAddr !== settings.pluginMarketAddr)
      settings.pluginMarketAddr = normalizePluginMarketAddr(values.pluginMarketAddr);
    if (values.npmRegistry !== undefined && values.npmRegistry !== settings.npmRegistry)
      settings.npmRegistry = normalizeNpmRegistry(values.npmRegistry);
    await saveMarketSettings(ctx);
  }

  ctx.settingsForm.declare({
    defaults: () => ({ ...new MarketSettings() }),
    fields: () => buildFields([]),
    loadFields: loadMarketFields,
    read: () => ({ ...marketSettings() }),
    write: writeMarketSettings
  });
}
