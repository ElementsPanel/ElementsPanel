import { Logger, type ForkScope } from "cordis";
import {
  packagePluginRoots,
  installNpmPlugin,
  npmRuntimePackage,
  latestNpmRuntimeVersion,
  updateNpmRuntime,
  canRestartProcess,
  uninstallNpmPlugin,
  isEssentialNpmPlugin,
  forgetPluginModules,
  loadPluginModule,
  pluginBackendRevision,
  resolvePluginEntry,
  watchNpmPlugins,
  applyPluginOverrides,
  writePluginOverride,
  readPluginOverrides,
  validatePluginCompatibility,
  validatePluginSettings,
  createPluginQueue,
  trackPluginDisposal,
  withBackendPluginDependencies,
  missingBackendPluginDependencies,
  requestProcessRestart,
  isProcessRestartPending,
  type NpmUpdateBatchOptions,
  type NpmUpdateBatchResult,
  type PluginState,
  type PluginChangeResult,
  discoverPluginsFromRoots,
  sortPlugins,
  type DiscoverPluginsOptions,
  type DiscoveredPlugin,
  type PluginManifest
} from "mcsmanager-common";
import path from "path";
import { ctx, type DaemonPluginContext, type DaemonSettingsSchema } from "./context";

/**
 * Discover plugins through the shared manifest layer, then let Cordis manage dependencies and
 * scoped effects.
 * Isolate plugin failures so the host can keep running.
 */

const logger = new Logger("plugin");
const queue = createPluginQueue();
let versions: Pick<DaemonPluginRecord, "id" | "version" | "dual">[] | undefined;

function change<T>(operation: () => Promise<T>) {
  return queue(operation).finally(() => {
    versions = undefined;
  });
}
const settle = trackPluginDisposal(ctx);
const unloading = new Set<string>();
const codeRevisions = new Map<string, string>();
let watching = false;
// Batch updates keep the entire running graph until the next process starts.
let restartOnly = false;
const reloadGates = new Set<Promise<void>>();

const ENTRY_FIELDS = ["daemon", "backend", "main", "entry"];
const ENTRY_CANDIDATES = [
  "src/index.js",
  "src/index.cjs",
  "src/index.mjs",
  "src/daemon.js",
  "src/daemon.cjs",
  "src/daemon.mjs"
];
const FOUNDATION_PLUGIN_IDS = new Set(["i18n", "storage", "runtime"]);
const RESTART_CONFIG_PLUGIN_IDS = new Set([...FOUNDATION_PLUGIN_IDS, "server", "config"]);

/** A daemon plugin module, as its backend entry exports it. */
export interface DaemonPluginModule {
  /** Services the plugin cannot work without. cordis waits for them to appear. */
  inject?: string[] | Record<string, { required: boolean }>;
  apply(ctx: DaemonPluginContext, config?: unknown): void | Promise<void>;
}

export interface DaemonPluginEntry {
  packageRoot?: string;
  manifest: PluginManifest;
  directory: string;
  folder: string;
  entry?: string;
  backendRevision?: string;
  restartRequired?: boolean;
  fork?: ForkScope;
  error?: Error;
}

const loaded: DaemonPluginEntry[] = [];

function discoverDaemonPlugins(options: DiscoverPluginsOptions, overrides = true) {
  // Resolve npm dependencies and development workspace packages; ignore legacy plugin directories.
  const plugins = discoverPluginsFromRoots(packagePluginRoots("daemon"), {
    ...options,
    includeDisabled: true
  });
  return (overrides ? applyPluginOverrides(plugins) : plugins).filter(
    (plugin) => options.includeDisabled || plugin.manifest.enabled !== false
  );
}

/** Exposes the loader's own registry without pulling it into a plugin bundle. */
function ensureDaemonPluginService() {
  if (ctx.get("plugins")) return;
  const runtime = npmRuntimePackage("daemon");
  ctx.provide("plugins", undefined, true);
  ctx.set("plugins", {
    runtime: {
      get installed() {
        return runtime ? npmRuntimePackage("daemon") ?? null : null;
      },
      async check() {
        if (!runtime || !canRestartProcess()) return null;
        return { ...runtime, latestVersion: await latestNpmRuntimeVersion("daemon") };
      },
      update: (options) =>
        change(async () => {
          if (!runtime || !canRestartProcess())
            throw new Error("Daemon updates require an npm installation managed by the launcher.");
          if (options.reloadAfter) deferRestartUntil(options.reloadAfter);
          const record = await updateNpmRuntime({ side: "daemon", version: options.version });
          return { ...record, restartRequired: !restartDaemonProcess() };
        })
    },
    get restartPending() {
      return isProcessRestartPending(ctx);
    },
    get loaded() {
      return getLoadedDaemonPlugins();
    },
    inventory: getDaemonPluginInventory,
    versions() {
      versions ??= discoverDaemonPlugins({ entryFields: [], includeDisabled: true }).map(
        ({ manifest }) => ({
          id: manifest.id,
          version: manifest.version,
          dual: manifest.dual === true
        })
      );
      return versions.map((record) => ({ ...record }));
    },
    setEnabled: setDaemonPluginEnabled,
    install: installDaemonNpmPlugin,
    updateBatch: updateDaemonNpmBatch,
    remove: removeDaemonPlugin,
    configure: configureDaemonPlugin,
    configuration: (id: string): DaemonSettingsSchema => {
      const manifest = findPlugin(id).manifest;
      return {
        id,
        fields: (Array.isArray(manifest.configFields)
          ? manifest.configFields
          : []) as DaemonSettingsSchema["fields"],
        values: (manifest.config || {}) as Record<string, unknown>
      };
    },
    runExclusive: change,
    waitForDisposal: settle,
    reload: reloadDaemonPlugins
  });
}

function deferRestartUntil(gate: Promise<void>) {
  reloadGates.add(gate);
  void gate.finally(() => reloadGates.delete(gate)).catch(() => {});
}

function restartDaemonProcess() {
  return requestProcessRestart(ctx, settle, async () => {
    while (reloadGates.size) await Promise.all([...reloadGates]);
    await change(async () => {});
  });
}

/**
 * The plugin object a module exports, whether as named exports or as `default`.
 *
 * Only an object counts: every function has `Function.prototype.apply`, so a
 * module whose default export is a function would otherwise be mistaken for a
 * plugin and then called with the context as `this`.
 */
function toModule(value: any, id: string): DaemonPluginModule | undefined {
  for (const candidate of [value, value?.default]) {
    if (typeof candidate !== "object" || candidate === null) continue;
    if (typeof candidate.apply === "function") return candidate;
  }
  logger.warn(`Daemon plugin "${id}" must export an apply() function.`);
  return undefined;
}

function forgetCachedModule(entry?: string, directory?: string) {
  if (directory || entry) forgetPluginModules(directory || path.dirname(entry!));
}

/** Requires one plugin's entry module and hands it to cordis. */
async function installPlugin(plugin: DiscoveredPlugin): Promise<DaemonPluginEntry> {
  const record: DaemonPluginEntry = { ...plugin, backendRevision: "" };
  if (!plugin.entry) {
    logger.warn(`Daemon plugin "${plugin.manifest.id}" has no entry module.`);
    return record;
  }
  try {
    record.backendRevision = backendRevision(plugin);
    validatePluginCompatibility(plugin.manifest.elements);
    codeRevisions.set(plugin.manifest.id, record.backendRevision!);
    const exported = toModule(
      await loadPluginModule(
        plugin.entry,
        plugin.packageRoot || plugin.directory,
        record.backendRevision!
      ),
      plugin.manifest.id
    );
    if (!exported) throw new Error(`Plugin "${plugin.manifest.id}" must export apply().`);
    const module = withBackendPluginDependencies(
      exported,
      plugin.manifest.id,
      plugin.manifest.backendInject
    );
    // Apply plugins in priority order and await asynchronous setup.
    // Capture synchronous errors before Cordis disposes the scope so failed plugins are reported correctly.
    let applied: unknown;
    let thrown: unknown;
    // Use the manifest id for the plugin scope and log name.
    record.fork = ctx.plugin(
      {
        ...module,
        name: plugin.manifest.id,
        apply: (...args) => {
          try {
            return (applied = module.apply(...args));
          } catch (error) {
            thrown = error;
            throw error;
          }
        }
      },
      plugin.manifest.config
    );
    if (thrown) throw thrown;
    await applied;
    logger.info(`Daemon plugin loaded: ${plugin.manifest.id}`);
  } catch (error: any) {
    // Dispose partial registrations when plugin startup fails.
    record.error = error instanceof Error ? error : new Error(String(error));
    record.fork?.dispose();
    record.fork = undefined;
    logger.error(`Daemon plugin failed to load: ${plugin.manifest.id}`, error);
  }
  return record;
}

/** Discovers, requires and installs every enabled plugin, in manifest order. */
export async function loadDaemonPlugins(): Promise<readonly DaemonPluginEntry[]> {
  ensureDaemonPluginService();
  const discovered = discoverDaemonPlugins({
    entryFields: ENTRY_FIELDS,
    entryCandidates: ENTRY_CANDIDATES,
    onWarning: (message, error) => logger.warn(message, error)
  });
  for (const plugin of discovered) {
    if (loaded.some((record) => record.manifest.id === plugin.manifest.id)) continue;
    loaded.push(await installPlugin(plugin));
  }
  sortPlugins(loaded);
  if (!watching) {
    watching = true;
    watchNpmPlugins(ctx, "daemon", reloadDaemonPlugins);
  }
  return loaded;
}

/** Reconcile npm installation changes after all effects from the previous revision are disposed. */
export function reloadDaemonPlugins(): Promise<readonly DaemonPluginEntry[]> {
  return change(reconcilePlugins);
}

function backendEntry(plugin: DiscoveredPlugin) {
  return resolvePluginEntry(plugin.directory, plugin.manifest, {
    entryFields: ENTRY_FIELDS,
    entryCandidates: ENTRY_CANDIDATES
  });
}

function backendRevision(plugin: DiscoveredPlugin) {
  const entry = backendEntry(plugin);
  return entry ? pluginBackendRevision(entry, plugin.packageRoot || plugin.directory) : "";
}

async function reconcilePlugins() {
  if (restartOnly) return loaded;
  ensureDaemonPluginService();
  const discovered = discoverDaemonPlugins({
    entryFields: ENTRY_FIELDS,
    entryCandidates: ENTRY_CANDIDATES,
    onWarning: (message, error) => logger.warn(message, error)
  });
  const next = new Map(discovered.map((plugin) => [plugin.manifest.id, plugin]));
  const codeChanged = (running: (typeof loaded)[number], plugin: DiscoveredPlugin) =>
    running.entry !== backendEntry(plugin) ||
    running.manifest.version !== plugin.manifest.version ||
    running.backendRevision !== backendRevision(plugin);
  // Core code runs only in a fresh process. Keep the current graph and its
  // reply transport alive until the installation response has been delivered.
  const requiresRestart = loaded.filter((running) => {
    const plugin = next.get(running.manifest.id);
    return (
      plugin &&
      (isEssentialNpmPlugin(running.manifest.id) ||
        running.manifest.restartRequired === true ||
        plugin.manifest.restartRequired === true) &&
      codeChanged(running, plugin)
    );
  });
  if (requiresRestart.length) {
    for (const running of loaded) {
      if (isEssentialNpmPlugin(running.manifest.id) && !next.has(running.manifest.id))
        throw new Error(`Missing essential plugin during restart: ${running.manifest.id}`);
    }
    for (const plugin of discovered) {
      if (!isEssentialNpmPlugin(plugin.manifest.id)) continue;
      validatePluginCompatibility(plugin.manifest.elements);
      if (!plugin.entry) throw new Error(`Missing essential plugin entry: ${plugin.manifest.id}`);
    }
    for (const running of requiresRestart) running.restartRequired = true;
    restartDaemonProcess();
    return loaded;
  }
  const removed: (typeof loaded)[number][] = [];
  for (const running of [...loaded].reverse()) {
    const plugin = next.get(running.manifest.id);
    const changed =
      plugin &&
      (codeChanged(running, plugin) ||
        JSON.stringify(running.manifest.config) !== JSON.stringify(plugin.manifest.config));
    if ((!plugin || changed) && !RESTART_CONFIG_PLUGIN_IDS.has(running.manifest.id)) {
      await removeRunning(running.manifest.id);
      removed.push(running);
    }
  }
  for (const running of removed)
    forgetCachedModule(running.entry, running.packageRoot || running.directory);
  const pending = discovered.filter(
    (plugin) => !loaded.some((record) => record.manifest.id === plugin.manifest.id)
  );
  for (const plugin of pending)
    forgetCachedModule(plugin.entry, plugin.packageRoot || plugin.directory);
  for (const plugin of pending) {
    loaded.push(await installPlugin(plugin));
    await settle();
  }
  sortPlugins(loaded);
  await settle();
  return loaded;
}

/** Install or update an npm dependency, retaining the user's enablement on upgrades. */
export function installDaemonNpmPlugin(options: {
  name: string;
  version?: string;
  pluginId?: string;
  registry?: string;
  reloadAfter?: Promise<void>;
}) {
  return change(async () => {
    if (options.reloadAfter) {
      const gate = options.reloadAfter;
      deferRestartUntil(gate);
    }
    const before = new Map(getDaemonPluginInventory().map((plugin) => [plugin.id, plugin]));
    const record = await installNpmPlugin({ ...options, side: "daemon" });
    const previous = before.get(record.pluginId);
    const preference = readPluginOverrides().plugins[record.pluginId]?.enabled;
    // A dual package can already be visible here after the other side installed
    // it. Explicitly installing this side enables it unless the user disabled it.
    if (!previous || (!previous.enabled && preference === undefined))
      writePluginOverride(record.pluginId, { enabled: true });
    await reconcilePlugins();
    const result = changedRecord(record.pluginId);
    if (isProcessRestartPending(ctx)) result.result = { saved: true, application: "pending" };
    return result;
  });
}

/** Finish all npm changes before requesting one full process restart. */
export function updateDaemonNpmBatch(
  options: NpmUpdateBatchOptions
): Promise<NpmUpdateBatchResult> {
  return change(async () => {
    if (options.reloadAfter) deferRestartUntil(options.reloadAfter);
    const results: NpmUpdateBatchResult["results"] = [];
    let changed = false;
    const inventory = new Map(getDaemonPluginInventory().map((plugin) => [plugin.id, plugin]));
    const updates = [...options.updates].sort((a, b) => Number(!!a.runtime) - Number(!!b.runtime));
    for (const update of updates) {
      try {
        let version: string;
        if (update.runtime) {
          if (update.name !== "@elementspanel/daemon" || !canRestartProcess())
            throw new Error("Runtime updates require an npm installation managed by the launcher.");
          version = (await updateNpmRuntime({ side: "daemon", version: update.version })).version;
        } else {
          const previous = inventory.get(update.pluginId!);
          if (!previous || previous.packageName !== update.name)
            throw new Error("The plugin is not installed as the requested npm package.");
          const record = await installNpmPlugin({
            name: update.name,
            pluginId: update.pluginId,
            version: update.version,
            registry: options.registry,
            side: "daemon"
          });
          restartOnly = changed = true;
          const preference = readPluginOverrides().plugins[record.pluginId]?.enabled;
          if (!previous.enabled && preference === undefined)
            writePluginOverride(record.pluginId, { enabled: true });
          version = record.version;
        }
        restartOnly = changed = true;
        results.push({ ...update, version });
      } catch (error) {
        logger.warn(`Failed to update npm package ${update.name}:`, error);
        results.push({ ...update, error: String(error) });
      }
    }
    return {
      results,
      restartRequired: changed && !restartDaemonProcess()
    };
  });
}

/** Loads one of the small foundation plugins before feature plugins start. */
export async function loadDaemonFoundationPlugin(id = "i18n") {
  ensureDaemonPluginService();
  if (!FOUNDATION_PLUGIN_IDS.has(id)) {
    throw new Error(`Daemon plugin "${id}" is not a foundational plugin.`);
  }

  const existing = loaded.find((record) => record.manifest.id === id);
  if (existing) return existing;

  const plugin = discoverDaemonPlugins({
    entryFields: ENTRY_FIELDS,
    entryCandidates: ENTRY_CANDIDATES,
    onWarning: (message, error) => logger.warn(message, error)
  }).find((candidate) => candidate.manifest.id === id);
  if (!plugin?.entry) throw new Error(`Daemon foundation plugin not found: ${id}`);

  const record = await installPlugin(plugin);
  loaded.push(record);
  sortPlugins(loaded);
  if (record.error) throw record.error;
  const capability = id === "i18n" ? "i18n" : id === "storage" ? "storage" : "settings";
  if (!record.fork || !ctx.get(capability)) {
    throw new Error(`Daemon foundation plugin failed to initialize: ${id}`);
  }
  return record;
}

export function getLoadedDaemonPlugins(): readonly DaemonPluginEntry[] {
  return loaded;
}

/** One installed plugin, as the panel's plugin manager lists it. */
export interface DaemonPluginRecord {
  state: PluginState;
  result?: PluginChangeResult;
  id: string;
  packageName?: string;
  name?: string;
  version?: string;
  description?: string;
  priority?: number;
  /** Effective enablement after applying the user override. */
  enabled: boolean;
  /** Declares a two-sided plugin whose other half must exist on the panel. */
  dual: boolean;
  /** Whether the manifest names an entry module at all. */
  hasEntry: boolean;
  /** Whether the plugin is running in this process right now. */
  running: boolean;
  /** Why it is not running, when it should be. */
  error?: string;
  missingDependencies?: string[];
  /** Whether the daemon may remove this plugin package in the current environment. */
  removable: boolean;
}

/**
 * List disabled plugins so they can be enabled again. Skip entry resolution because inventory
 * describes installed packages.
 */
export function getDaemonPluginInventory(): DaemonPluginRecord[] {
  return discoverDaemonPlugins({
    entryFields: [],
    includeDisabled: true,
    onWarning: (message, error) => logger.warn(message, error)
  }).map((plugin) => {
    const running = loaded.find((item) => item.manifest.id === plugin.manifest.id);
    const state = pluginState(plugin, running);
    return {
      id: plugin.manifest.id,
      packageName: plugin.packageName,
      name: typeof plugin.manifest.name === "string" ? plugin.manifest.name : undefined,
      version: plugin.manifest.version,
      description: plugin.manifest.description,
      priority: plugin.manifest.priority,
      enabled: plugin.manifest.enabled !== false,
      dual: plugin.manifest.dual === true,
      hasEntry: ENTRY_FIELDS.some((field) => typeof plugin.manifest[field] === "string"),
      running: state === "active",
      state,
      missingDependencies: missingBackendPluginDependencies(
        ctx,
        plugin.manifest.backendInject,
        running?.fork?.runtime.inject
      ),
      error:
        running?.error?.message ||
        running?.fork?.runtime.error?.message ||
        running?.fork?.error?.message,
      removable: !!plugin.packageRoot && !isEssentialNpmPlugin(plugin.manifest.id)
    };
  });
}

/** Persist the user override, then serialize disposal/activation and report both outcomes. */
export function setDaemonPluginEnabled(id: string, enabled: boolean): Promise<DaemonPluginRecord> {
  return change(async () => {
    if (typeof enabled !== "boolean") throw new Error("Invalid plugin enablement.");
    if (FOUNDATION_PLUGIN_IDS.has(id) && !enabled)
      throw new Error(`The essential plugin "${id}" cannot be disabled.`);
    const plugin = findPlugin(id);
    writePluginOverride(id, { enabled });
    let failure: string | undefined;
    try {
      const existing = loaded.find((item) => item.manifest.id === id);
      if (!enabled || existing?.error || existing?.fork?.runtime.status === 3)
        await removeRunning(id);
      if (enabled && !loaded.some((item) => item.manifest.id === id)) {
        forgetCachedModule(plugin.entry, plugin.packageRoot || plugin.directory);
        loaded.push(
          await installPlugin({ ...plugin, manifest: { ...plugin.manifest, enabled: true } })
        );
        sortPlugins(loaded);
      }
      await settle();
    } catch (error) {
      failure = String(error);
    }
    return changedRecord(id, failure);
  });
}

/** Dispose the running scope before npm removes the dependency that owns its files. */
export function removeDaemonPlugin(id: string): Promise<void> {
  return change(async () => {
    const plugin = findPlugin(id);
    if (!plugin.packageRoot) throw new Error("Source plugins cannot be removed.");
    if (isEssentialNpmPlugin(id))
      throw new Error(`The essential plugin "${id}" cannot be uninstalled.`);
    await removeRunning(id);
    forgetCachedModule(plugin.entry, plugin.packageRoot);
    try {
      await uninstallNpmPlugin(id, { side: "daemon" });
    } catch (error) {
      await reconcilePlugins();
      throw error;
    }
    codeRevisions.delete(id);
    await reconcilePlugins();
  });
}

function findPlugin(id: string, overrides = true) {
  const plugin = discoverDaemonPlugins(
    {
      entryFields: ENTRY_FIELDS,
      entryCandidates: ENTRY_CANDIDATES,
      includeDisabled: true
    },
    overrides
  ).find((item) => item.manifest.id === id);
  if (!plugin) throw new Error(`Plugin not found: ${id}`);
  return plugin;
}

async function removeRunning(id: string) {
  const index = loaded.findIndex((item) => item.manifest.id === id);
  if (index < 0) return;
  const record = loaded[index];
  unloading.add(id);
  try {
    record.fork?.dispose();
    await settle();
  } finally {
    loaded.splice(loaded.indexOf(record), 1);
    unloading.delete(id);
  }
}

function pluginState(plugin: DiscoveredPlugin, running?: DaemonPluginEntry): PluginState {
  if (unloading.has(plugin.manifest.id)) return "unloading";
  if (plugin.manifest.enabled === false) return "disabled";
  if (running?.error || running?.fork?.error || running?.fork?.runtime.error) return "failed";
  if (!running || running.restartRequired) return "restart-required";
  if (!running.entry) return "active";
  if (
    running.entry !== backendEntry(plugin) ||
    running.manifest.version !== plugin.manifest.version ||
    running.backendRevision !== backendRevision(plugin) ||
    JSON.stringify(running.manifest.config) !== JSON.stringify(plugin.manifest.config)
  )
    return "restart-required";
  const fork = running.fork;
  if (!fork) return "failed";
  if (!fork.ready) return "pending";
  const state = fork.runtime.status === 2 ? fork.status : fork.runtime.status;
  return (
    (["pending", "loading", "active", "failed", "failed"] as PluginState[])[state] || "pending"
  );
}

function changedRecord(id: string, failure?: string): DaemonPluginRecord {
  const record = getDaemonPluginInventory().find((item) => item.id === id)!;
  const application =
    failure || record.state === "failed"
      ? "failed"
      : record.state === "restart-required"
      ? "restart-required"
      : ["pending", "loading", "unloading"].includes(record.state)
      ? "pending"
      : "applied";
  return { ...record, result: { saved: true, application, error: failure || record.error } };
}

/** Config replaces the package default as one user-owned layer. Validate before saving. */
export function configureDaemonPlugin(
  id: string,
  config: Record<string, unknown> | null
): Promise<DaemonPluginRecord> {
  return change(async () => {
    const plugin = findPlugin(id);
    const resetting = config === null;
    if (resetting)
      config = (findPlugin(id, false).manifest.config || {}) as Record<string, unknown>;
    if (!config || typeof config !== "object" || Array.isArray(config))
      throw new Error("Plugin config must be an object.");
    validatePluginCompatibility(plugin.manifest.elements);
    const running = loaded.find((item) => item.manifest.id === id);
    const replaced =
      plugin.entry && codeRevisions.has(id) && codeRevisions.get(id) !== backendRevision(plugin);
    if (!replaced && typeof running?.fork?.runtime.schema === "function")
      running.fork.runtime.schema(config);
    if (Array.isArray(plugin.manifest.configFields))
      validatePluginSettings(plugin.manifest.configFields, config);
    writePluginOverride(id, { config: resetting ? undefined : config });
    // Core network/storage configuration is applied on restart; never tear down the reply path.
    if (RESTART_CONFIG_PLUGIN_IDS.has(id)) {
      return {
        ...getDaemonPluginInventory().find((item) => item.id === id)!,
        result: { saved: true, application: "restart-required" }
      };
    }
    let failure: string | undefined;
    try {
      await removeRunning(id);
      forgetCachedModule(plugin.entry, plugin.packageRoot || plugin.directory);
      if (plugin.manifest.enabled !== false) {
        loaded.push(await installPlugin({ ...plugin, manifest: { ...plugin.manifest, config } }));
        sortPlugins(loaded);
        await settle();
      }
    } catch (error) {
      failure = String(error);
    }
    return changedRecord(id, failure);
  });
}
