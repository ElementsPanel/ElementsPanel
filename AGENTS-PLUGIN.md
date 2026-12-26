# ElementsPanel plugin development in an installed npm project

You are developing a plugin in an initialized ElementsPanel project that runs compiled npm packages. Work in the installation containing `package.json` with `"workspaces": ["external/*"]`. Put the plugin's sources and build configuration under `external/<id>/`. Use the installed panel and daemon packages for the runtime, and their public modules and Cordis services for integration.

[Workspace commands](#workspace-commands) · [Package contract](#package-layout-and-metadata) · [Browser API](#panel-browser-api) · [Backend APIs](#backend-apis) · [Built-in modules](#built-in-frontend-modules-and-feature-services) · [HTTP and Socket.IO](#http-and-socketio-interfaces) · [Implementation examples](#implementation-examples)

## Ask the user first

Before scaffolding a new plugin, ask the user both questions and wait for their answers.

1. **What is the plugin's name?** Accept a short name such as `example`, an npm name such as `epanel-plugin-example`, or a scoped name such as `@acme/example`. The last form becomes `@acme/epanel-plugin-example`.
2. **What type of plugin do you want?** Offer **panel only** for panel-side HTTP services and browser UI, **daemon only** for node-side features, or **both (dual)** for one package with panel and daemon halves. A panel plugin can use a no-op entry for a half it does not need.

Confirm an existing workspace's identity and side when the request is ambiguous. Use the supplied name and side explicitly in noninteractive commands. The CLI otherwise defaults to panel in noninteractive mode. Ask for the feature requirements if they are missing, and verify that the installation has the runtime sides needed to exercise the feature.

## Workspace commands

Use Node.js 22.15 or later. Run these examples from the initialized project root with npm. Substitute the confirmed name and choose exactly one of `--panel`, `--daemon`, or `--both` (`--dual` is an alias).

- `npx @elementspanel/init@latest my-panel` — Initializes a fresh installation when needed. It offers full, panel-only and daemon-only layouts. The noninteractive options include `--template full|panel|daemon`, `--panel-port`, `--daemon-port`, `--language en|zh`, `--yes`, and `--install` or `--no-install`. Use the initializer and matching runtime versions available to the installation when working from local npm assets.
- `npm run setup` — Interactively asks for the name and type. Equivalent to `npm exec -- epanel-workspace setup`.
- `npm run setup -- example --panel --yes` — Scaffolds `external/example`, updates the existing service manifests for the chosen sides, and installs dependencies by default. Substitute the user's choice of side. Use `--no-install` to defer installation and `--language en` or `--language zh` to select prompt language.
- `npm install` — Installs the root workspace and invokes the generated `postinstall`, which installs the panel and daemon side dependencies.
- `npm exec -- epanel-workspace install` — Installs dependencies for each existing side directory. Supports `--ignore-scripts`. Use the root installation for workspace build dependencies.
- `npm run build -- example` — Builds selected workspaces by directory name or full npm package name. Multiple names are accepted. With no arguments, `npm run build` builds all workspaces. The direct command is `npm exec -- epanel-workspace build example`.
- `npm run build --workspace epanel-plugin-example` — Runs the selected package's own build script. From its directory, run `npm run build`.
- `npm pack --workspace epanel-plugin-example --dry-run --ignore-scripts` — Checks the tarball contents after a successful build. Drop `--dry-run` to produce a local tarball. The generated package also has a `prepack` script that builds when npm runs lifecycle scripts.
- `npm run pub -- example` — Publishes the selected package with public access. The direct command is `npm exec -- epanel-workspace publish example`. The CLI also accepts `pub` as an alias. An unfiltered `npm run pub` selects all workspaces. Publish only when the user explicitly requests it.
- `npm run update:plugins` — Looks up and reapplies the compatible built-in plugin versions for the installed runtimes. Use it for an explicitly requested built-in update.
- `npm exec -- epanel-workspace --help` — Shows the installed workspace CLI's commands and flags.

The generated `start` script runs the compiled assets via `epanel start --with-daemon`, `epanel start`, or `epanel-daemon start` according to the installation layout. A full installation also has `start:panel` and `start:daemon`. The runtime CLI accepts `--cwd <project>` and the corresponding `--panel-dir <directory>` or `--daemon-dir <directory>`. The panel CLI also accepts `--with-daemon`, `--daemon-dir` for its local daemon, and `--open` for the Windows browser launch. The packaged CLIs report versions via `--version`.

The generated `dev` script and the full layout's `dev:panel` and `dev:daemon` select the workspace source loader (`epanel dev` and `epanel-daemon dev`). Keep dev servers stopped. Verify with the workspace build, package inspection, and checks that run without a server.

## Package layout and metadata

```text
<installed-project>/
  package.json
  panel/package.json                         # If the panel side is installed
  daemon/package.json                        # If the daemon side is installed
  external/<id>/
    package.json
    tsconfig.json
    scripts/build.cjs
    panel/
      plugin.json
      src/backend/index.ts
      src/frontend.ts
      backend/index.cjs                      # Build output
      frontend/index.js                      # Build output, with chunks and assets
    daemon/
      plugin.json
      src/backend/index.ts
      backend/index.cjs                      # Build output
```

- The plugin ID matches `^[a-z][a-z0-9_-]{1,63}$`. The workspace directory uses that ID even for scoped packages. The npm package name must be `epanel-plugin-<id>` or `@scope/epanel-plugin-<id>` when created by the CLI. Choose an ID and asset folder unique on each service side. The installed host reserves its built-in IDs.
- Put npm identity and display metadata in the workspace `package.json`, including `name`, `version`, `description`, `displayName`, `author`, `contributors`, `license`, `repository`, `homepage`, `keywords` and `changelog` as applicable. `elementspanel.id` identifies the plugin. Set `elementspanel.dual: true` for a package that ships both sides. Market metadata can include `elementspanel.category` and `elementspanel.changelog`.
- Describe each supplied side with `elementspanel.panel` or `elementspanel.daemon`. The compiled runtime requires a package-relative `directory` strictly below the package root and a `folder` that matches the ID pattern. `folder` is the public asset path segment and can differ from `id`. Side metadata overrides shared metadata while the package owns the ID and version.
- Keep each side's `plugin.json` entry-only. The scaffold writes `{ "backend": "backend/index.cjs", "frontend": "frontend/index.js" }` for panel and `{ "backend": "backend/index.cjs" }` for daemon. Paths are relative to the side directory. The loaders accept the legacy backend aliases in order `panel, backend, main, entry` or `daemon, backend, main, entry`, and `frontend, ui` in the browser manifest. Use the scaffold's canonical keys. A custom package can omit the panel backend or browser entry. The standard build expects both source entries for a panel workspace and a backend entry for a daemon workspace.
- The scaffold's own build script compiles each backend with esbuild to Node 22 CommonJS, keeping npm packages external. It compiles the panel browser entry with Vite to an ES module with Vue SFC and JSX support, relative asset URLs, an `index.js` entry, hashed chunks and assets under `frontend/`. The backend loader also accepts compiled ESM. List private backend runtime imports in the plugin's `dependencies` and ship all required runtime assets in `files`.
- The scaffold declares the runtime packages as optional peers for the selected sides. A dual package can be installed on a panel or daemon host independently. The side's service `package.json` owns the dependency version and `elementspanel.plugins[id] = packageName`. Setup adds a `file:../external/<id>` dependency and explicit mapping to each selected side that already exists. Host metadata supplies reserved identities and frontend compatibility information.
- In compiled mode, explicitly mapped external packages are disabled by default and can be enabled in the plugin configuration UI for the panel and each relevant daemon. Built-ins and automatically discovered dependencies with a valid plugin name and metadata default to enabled, subject to manifest and saved overrides. Selecting a side absent from the installation still creates its source tree. Install and register that half on the matching host before trying it there.

The side metadata fields below complement `directory` and `folder`.

- `enabled?: boolean` — `false` disables the side unless a saved override enables it.
- `priority?: number` — Ascending order, default `0`, then stable ID order. Use dependencies for required ordering.
- `elements?: { api: number, sdk?: number }` — Compatibility declaration. The plugin API is `1` and the browser SDK version is `1.0.0` (SDK major `1`). An omitted declaration is accepted for legacy packages. An unsupported declaration fails activation.
- `backendInject?: string[]` — Plugin IDs required on the same backend side. A dependency becomes ready after its `apply` completes.
- `config?: unknown`, `configFields?: SettingField[]` — Backend `apply` configuration default and optional manifest-declared form schema for the low-level configuration API. Persisted overrides replace the object.
- `frontendInject?: string[]` — Panel plugin IDs whose browser entries must be active. Setup starts with `["console", "i18n"]`. Add the owners of public modules and services your browser code requires.
- `frontendConfig?: unknown` — Public configuration passed to browser `apply`. Put only browser-readable values here. Backend `config` stays server-side.
- `frontendRequired?: boolean` — An inactive required entry fails the startup audit. Reserve it for entries the host cannot operate without.
- `frontendImmediate?: boolean` — Foundation metadata published to the browser. Compiled startup explicitly starts `runtime`, `i18n` and `console`, then applies the remaining graph. Use `frontendInject` for ordering.
- `frontendApi?: number`, `frontendImports?: string[]` — The external workspace build writes API `1` and the sorted bare module specifiers present in the browser output. The host checks the declared imports against its module list and the installed providers.
- `styles?: string[]` — Side-relative CSS paths inside `frontend/`. The build populates this field from emitted CSS and the browser removes registered style links on unload.
- `frontendExports?: Record<string, string>` — Panel public ESM entry points. Keys are `.` or slash-separated segments matching `[a-zA-Z0-9_-]+`. Values are compiled files inside `frontend/`, relative to the panel side. The host maps `.` to `@elementspanel/epanel-plugin-<id>` and other keys to subpaths of that specifier. For a workspace provider, extend its build to emit each entry and list the emitted path here.
- `frontendAssets?: string[]` — Host-relative asset dependencies of legacy bundles. API 1 plugins should ship their own chunks and assets.
- `development?: { backend?: string, frontend?: string }` — Optional side-relative source entry overrides used by the packaged source loader. The default workspace build discovers its own scaffold entry filenames. Keep the published side manifests pointed at compiled output.

### Shared plugin module and lifecycle

```ts
interface PluginModule<Context> {
  inject?: string[] | Record<string, { required: boolean }>;
  apply(ctx: Context, config?: unknown): void | Promise<void>;
}
```

Export named `apply` and optionally `inject`, or export a default object with those members. The host passes the plugin's scoped Cordis context and uses the manifest ID as `ctx.name`. Module `inject` lists **Cordis service names**. The manifest's `backendInject` and `frontendInject` list **plugin IDs**. Required services gate `apply`. Use `ctx.get(name)` for an optional service, or `ctx.inject([...], scoped => { ... })` to register effects only while services are present. A plugin can publish a service using `ctx.set(name, value)` or a scoped Cordis `Service`. Where a backend plugin needs schema validation of its `config`, an exported Cordis `Config` schema can complement the manifest settings fields.

Register through the context passed to `apply`. Scoped registration methods return a disposer wherever indicated. Use `ctx.effect(() => cleanup)`, `ctx.on("dispose", cleanup)`, `ctx.setTimeout(callback, ms)` and `ctx.setInterval(callback, ms)` for cleanup of your own resources. Attach raw Socket.IO or event-emitter listeners inside an effect with the corresponding removal in its disposer. `ctx.logger` and `ctx.logger(name)` use the host's logger. Allow an asynchronous `apply` to finish initialization and make disposal safe after partial setup. The host drops partial registrations on startup failure and waits for tracked asynchronous disposers on reload.

The panel backend emits `process/restarting` and `plugins/reloading`. The daemon additionally emits `process/starting` and `plugins/reloaded` for instance handover. The browser emits `plugins/loaded` before the console mounts or remounts. Cordis also supplies `ready` and `dispose`. Use scoped events when a plugin needs to follow host startup or teardown.

The host can reconcile changed or removed entries and dependencies in place. A runtime update, certain foundational configuration changes, or changes that affect shared dependencies can require a process restart. Changes to browser public module mappings require a document reload. Inspect the application outcome and diagnostics before treating a saved change as active.

## Panel browser API

### SDK and import map

The compiled panel advertises `elementspanel.frontendApi` and `elementspanel.frontendModules` in `@elementspanel/panel/package.json`. Its browser import map provides these exact specifiers.

```text
@elements-panel/sdk
vue
vue-router
pinia
vue-i18n
cordis
cosmokit
@vueuse/core
@vueuse/shared
vuetify
vuetify/components
vuetify/iconsets/mdi
```

Use these shared imports so the plugin and host use one copy of Vue, Cordis and the UI libraries. The template treats these exact names and `@elementspanel/epanel-plugin-*` as browser externals. Other imports are bundled normally. A shared library subpath needs to appear in the map, with `vuetify/styles` handled as a build-time CSS import. Source aliases such as `@/`, `@console/` and `@instance/` are repository build configuration. Use relative imports for workspace code. The compiled host ships a browser SDK bridge, and the npm runtime packages currently ship no standalone SDK declaration package or backend SDK declarations. When the installed tree lacks declarations, define narrow local TypeScript types from the signatures below. Source integrations can use type-only imports from the repository's context definitions.

The SDK exports `ctx`, `serviceRevision` (a shallow Vue ref), and `usePluginService<T>(name: string): T | undefined`. Read `usePluginService` in a Vue computed or other reactive consumer for optional providers. Use your scoped `ctx` to register effects. Also exported are `getLoadedPlugins()`, `getPluginDiagnostics()`, `auditFrontendPlugins()`, and the host bootstrap function `setupPanelFrontendPlugins(): Promise<void>`. The host calls the bootstrap once. The corresponding runtime controls are available under `ctx.plugins` and `window.ElementsPanelPlugins`.

The SDK also exports the plugin API/SDK version constants, `INSTANCE_TYPES`, `InstanceType`, and these instance category constants.

| Constant                      | Value                       |
| ----------------------------- | --------------------------- |
| `TYPE_UNIVERSAL`              | `universal`                 |
| `TYPE_MINECRAFT_JAVA`         | `minecraft/java`            |
| `TYPE_MINECRAFT_BEDROCK`      | `minecraft/bedrock`         |
| `TYPE_MINECRAFT_BUNGEECORD`   | `minecraft/java/bungeecord` |
| `TYPE_STEAM_SERVER_UNIVERSAL` | `steam/universal`           |
| `TYPE_HYTALE`                 | `hytale`                    |
| `TYPE_TERRARIA`               | `steam/terraria`            |

`DesktopInstanceShortcut` has `{ instanceId: string, daemonId: string, name: string }`. `getInstanceShortcutId({ instanceId, daemonId }): string` returns `console-<daemonId>-<instanceId>`. `parseDesktopInstanceShortcut(value): DesktopInstanceShortcut | undefined` checks the ID segments, a nonblank name of up to 200 characters, and a computed shortcut ID of up to 100 characters. `INSTANCE_SHORTCUT_DROP_EVENT` is `elementspanel:desktop-instance-shortcut-drop`. `QUICKSTART_ACTION_TYPE` maps `Minecraft`, `Bedrock`, `Hytale`, `Terraria`, `SteamGameServer`, `Docker`, and `AnyApp` to `minecraft`, `bedrock`, `hytale`, `terraria`, `steam`, `docker`, and `universal`. `QUICKSTART_METHOD` exposes `FAST`, `FILE`, `IMPORT`, `SELECT`, `EXIST`, `DOCKER` and `DOWNLOAD`.

### Browser context services

The browser's `PanelFrontendPluginContext` is a Cordis `Context` with the following services. A `Disposer` below means `() => void`.

- `startup` (`runtime`) — Read-only `language: string` and `showError(error: unknown): void`.
- `vue` (`console`) — Read-only Vue `app: App`, `pinia: Pinia` and `router: Router`.
- `console` (`console`) — Read-only `root: Component`.
- `i18n` (`i18n`) — Read-only `instance: I18n`, `supportedLanguages: readonly { label: string, value: string }[]`. `getSupportLanguages(): string[]`, `searchSupportLanguage(language): string`, `getCurrentLang(): string`, `setLanguage(language, reload = true): void`, `isCN(): boolean`, `isEN(): boolean`, `translate(...args): string`, `define(messages): Disposer`.
- `routes` (`console`) — `add(route: RouteRecordRaw): Disposer`, reactive `revision: number`, `isPluginRoute(path): boolean`, `ownerOf(path): string | undefined`. Read `revision` when reactively enumerating routes.
- `ui` (`console`) — `component(name: string, component: Component): Disposer` with restoration of the previous registration on unload. `globalComponent(component): Disposer` mounts an overlay for the scope. Read-only `globalComponents: readonly Component[]`.
- `slots` (`console`) — `register(name, componentOrHeaderAction, options?): Disposer`, `entries(name, props): readonly SlotEntry[]`. Slot and action shapes are below.
- `menus` (`console`) — `login(action: LoginAction): Disposer` and read-only `loginActions`.
- `actions` (`console`) — `instance(action: InstanceAction): Disposer`, `schedule(action: ScheduleAction): Disposer`, `terminal(action: TerminalAction): Disposer`. Read-only `instances`, `schedules`, `terminals`, and `terminalButtons(state: TerminalActionContext): TerminalButton[]`.
- `desktop` (`console`, with rendering from `desktop`) — `app(app: DesktopApp): Disposer`, `view(view: DesktopView): Disposer`, `open(request: DesktopWindowRequest): boolean`, `provideOpener(open): Disposer`, `provideWindow(component): Disposer`, `provideConfirmation(component): Disposer`. Read-only `apps`, `views`, `window: Component | undefined` and `confirmation: Component | undefined`. `open` returns false without an opener.
- `connection` (`console`) — `reconnect(): void` cancels the retry delay and probes. Read-only `state: { status, networkAvailable: boolean, generation: number, retryAttempt: number, lastError?: string, changedAt: number }`. Status is `connecting`, `connected`, `degraded` or `disconnected`.
- `plugins` (Browser host) — Read-only `loaded: readonly LoadedPanelFrontendPlugin[]`, `diagnostics: readonly PanelFrontendPluginDiagnostic[]`. `load(id)` and `reload(id)` return `Promise<LoadedPanelFrontendPlugin>`. `unload(id): Promise<boolean>` and `refresh(): Promise<readonly PanelFrontendPluginMetadata[]>`. `deferRefreshUntil(gate: Promise<void>): void` holds refresh until pending changes settle. `audit(): void` throws if required entries are inactive.
- `user` (`user`) — `restoreSession(): Promise<void>`, `api: UserPluginApi`, `desktopLoginWindow`, `desktopUsers`, `desktopUserInfo`, and `desktopStartMenuAvatar`. The avatar resolves to an MDI icon string in the built-in provider.
- `node` (`node`) — `api: NodePluginApi` and `useRemoteNode(options?: { poll?: boolean }): RemoteNodeHook`.
- `instance` (`instance`) — `api`, `modApi`, `openConsole(instance: unknown, daemonId: string): boolean`, `hooks` and `components`. See the feature service details below.
- `java` (`instance`) — Read-only `setupComponent: Component` for selecting a Java runtime.
- `terminal` (`instance`) — `api`, `TerminalCore`, `TerminalTags`, `TerminalTopTags`, `useTerminal()`, `useCommandHistory()`, `encodeConsoleColor(text: string): string`.
- `file` (`file`) — `api`, `useFileManager(instanceId?, daemonId?, sessionId?)`, `getFileConfigAddr({ addr, remoteMappings? }): string`, `uploadService`, `UploadFiles`, `getFileIcon(fileName, type?): string`, `getFileExtName(fileName): string`, `filterFileName(fileName): string`, `isCompressFile(fileName): boolean`. Components `FileEditor`, `ImageViewer`, `DesktopFileManager`, `DesktopFileEditor`, `DesktopImageViewer`. Dialogs `useUploadFileDialog(): Promise<string>`, `useDownloadFileDialog(): Promise<any>`, `useImageViewerDialog(instanceId, daemonId, fileName, frontDir): Promise<any>`.
- `market` (Optional app-market provider) — `api: Record<string, unknown>`, `openMarketDialog(daemonId?, instanceId?, options?: { autoInstall?: boolean, onlyDockerTemplate?: boolean }): Promise<unknown>`, `useMarketPackages(options?: Record<string, unknown>): unknown`. Resolve it on demand.
- `pluginMarket` (`market`) — `beginDependencyChange(): Disposer` marks a plugin or runtime dependency change and defers browser refresh. Call the returned finisher when the change has settled.

### Browser registration shapes

Use globally unique route names and plugin-prefixed IDs. The Vue Router uses hash history. The shell reads route metadata `icon?: Component | string`, `mainMenu?: boolean`, `permission?: number`, `redirect?: string | ((user, to, from) => string)`, `customClass?: string[]`, `condition?: () => boolean`, `public?: boolean`, `immersive?: boolean` and `breadcrumbs?: { name: string, path: string, mainMenu?: boolean, permission: number }[]`. The frontend roles are `ADMIN = 10`, `USER = 1` and `GUEST = 0`. Back protected UI with server-side permission and resource checks.

The slot names and shell-owned props are `shell.overlay` with `{}`, `shell.header.leading` with `{ mobile: boolean }`, and `shell.header.actions` with `{ mobile: boolean }`. All three accept components. The actions slot also accepts a descriptor. Registration options are `{ id?: string, order?: number, props?: Record<string, unknown>, condition?: (shellProps) => boolean }`. IDs default to a scope-owned sequence and must be unique per slot. Entries expose read-only `id`, `owner`, `name`, `component?`, `action?`, `order` and `props`. Entries render by ascending order then ID. Static props are applied after shell props.

```ts
type Label = string | (() => string);
type DisplayCondition = boolean | (() => boolean);

interface HeaderAction {
  title: Label;
  mdiIcon: Label;
  badge?: string | number | (() => string | number | undefined | null | false);
  click: (...args: any[]) => unknown;
  desktopClick?: () => unknown;
  customClass?: string | string[];
  onlyPC?: boolean;
  taskbar?: boolean;
  ariaControls?: string;
  expanded?: () => boolean;
  ripple?: () => number | undefined;
}
interface LoginAction {
  title: Label;
  icon?: Component | string;
  click: () => unknown;
  condition?: DisplayCondition;
}
interface DesktopApp {
  id: string;
  label: Label;
  icon: Component | string;
  color?: string;
  route?: string;
  component?: Component;
  condition?: DisplayCondition;
  initialWidth?: number;
  initialHeight?: number;
  view?: string;
}
interface DesktopView {
  id: string;
  component: Component;
  title: Label;
  icon: string;
  initialWidth?: number;
  initialHeight?: number;
  condition?: () => boolean;
  accepts?: (props: Record<string, unknown>) => boolean;
}
interface DesktopWindowRequest {
  id: string;
  view: string;
  title?: string;
  props?: Record<string, unknown>;
}
interface InstanceActionContext {
  mode: "normal" | "desktop";
  instanceId: string;
  daemonId: string;
  instanceInfo: unknown;
  daemon?: unknown;
  isGlobalTerminal: boolean;
}
interface InstanceAction {
  id: string;
  title: Label;
  icon: Component | string;
  mdiIcon: string;
  normalComponent?: Component;
  desktopComponent?: Component;
  condition?: (state: InstanceActionContext) => boolean;
  desktopInitialWidth?: number;
  desktopInitialHeight?: number;
}
interface ScheduleAction {
  type: string;
  title: Label;
  inputPlaceholder?: Label;
  condition?: () => boolean;
}
interface TerminalActionContext {
  mode: "normal" | "desktop";
  instanceId: string;
  daemonId: string;
  instanceInfo: unknown;
  isStopped: boolean;
  isRunning: boolean;
  isGlobalTerminal: boolean;
  isDockerMode: boolean;
  clearTerminal: () => void;
}
interface TerminalAction {
  id: string;
  title: Label;
  icon: Component | string;
  mdiIcon: string;
  type?: string;
  class?: string;
  noConfirm?: boolean;
  props?: Record<string, unknown>;
  click: (state: TerminalActionContext) => unknown;
  condition?: (state: TerminalActionContext) => boolean;
}
type TerminalButton = Omit<Required<TerminalAction>, "title" | "class" | "click" | "condition"> & {
  title: string;
  class?: string;
  click: () => unknown;
  condition: () => boolean;
};
```

These shapes correspond to the SDK's `PanelFrontend*` types. A Desktop app requires at least one of `view`, `component` or `route`. Use a registered view for restorable windows. An instance action requires at least one mode component. Duplicate action IDs or schedule types are rejected. Match a custom schedule type with a daemon `schedules.register` of the same type. Header badges hide on `false`, `null` or `undefined`. `taskbar` defaults to true and `desktopClick` can override the regular click handler in the Desktop tray. Terminal buttons bind the state at render time and default to `type: "default"`, `noConfirm: true` and empty props.

### Browser discovery and diagnostics

- `GET <panel-base>/plugins/manifest.json` returns a plain JSON array. Each entry contains `metadata`, `directory` (plugin ID), `assetDirectory` (public folder), `entry`, `styles: string[]`, `exports?: Record<string, string>` and `revision`. The metadata has `id` and may have `version`, `description`, `priority`, `elements`, `frontendApi`, `frontendImports`, `frontendInject`, `frontendImmediate`, `frontendRequired`, browser `config`, and `restartRequired`. Paths are relative to the manifest. The host serves compiled assets under `plugins/<folder>@<revision>/frontend/` and also supports the unversioned asset path.
- The bootstrap installs one import map from that snapshot before loading modules. The browser validates dependencies and compatibility, preloads resources, then activates entries in dependency order. Missing dependencies and cycles are diagnosed. `GET <panel-base>/plugins/events` is a server-sent event stream with JSON `{ revision: string, version: string }` and heartbeat comments. The browser refreshes the graph, dispatches `elementspanel:plugins-changed` and reloads the page when a host version or public module mapping changes.
- `LoadedPanelFrontendPlugin` carries `metadata`, `directory`, `state`, `requiredServices: readonly string[]`, `missingServices: readonly string[]`, `revision?`, `fork?`, `error?: Error`, `restartRequired?` and `reloadRequired?`. `PanelFrontendPluginDiagnostic` carries `id`, `state`, `required: boolean`, `revision?`, the two service lists, and `error?: string`. `window.ElementsPanelPlugins` exposes `load`, `unload`, `reload`, `refresh`, `deferRefreshUntil`, `loaded()`, `diagnostics()` and `audit()`.

## Backend APIs

Use the scoped `PanelPluginContext` or `DaemonPluginContext` received in the entry module. Both extend Cordis `Context` and use the host's Cordis dependency graph. The packaged runtime shares `cordis`, `@cordisjs/core`, `@cordisjs/logger`, `@cordisjs/timer`, `@cordisjs/schema`, `cosmokit`, `schemastery` and `reggol`. Bundled host internals, such as the repository's `mcsmanager-common` alias, are available through the documented context contracts.

### Panel backend context

- `settings` (`runtime`) — Read-only reference `config: SystemConfig`, `defaults(): SystemConfig`, `save(): Promise<void>`.
- `storage` (`storage`) — Read-only `TYPE: { FILE: 0, REDIS: 1 }`, `setStorageType(type: number): void`, `initialize(url: string): Promise<void>`. `getStorage()` returns async `store(category, uuid, object): Promise<void>`, `load(category, classz, uuid): Promise<any>`, `list(category): Promise<string[]>` and `delete(category, uuid): Promise<void>`. File helpers are `readDir(category): string[]`, `readFile(name): string`, `writeFile(name, data): void`.
- `i18n` (`i18n`) — Read-only `$t: typeof i18next.t` and `i18next`. `define(messages: Record<string, Record<string, unknown>>): Disposer`.
- `koa` (`server`) — Read-only `app: Koa`, `use(middleware: Koa.Middleware): Disposer`, `router(prefix?: string): Router` from `@koa/router`. Mounted middleware runs ahead of scoped routers. A scoped router comes mounted with `routes()` and `allowedMethods()`.
- `websocket` (`server`) — Read-only Socket.IO `io: Server` on the panel HTTP listener.
- `middleware` (`runtime`) — `permission(route: GuardedRoute): Koa.Middleware`, `validator(schema): Koa.Middleware`, read-only `instanceAccess: Koa.Middleware`, `speedLimit(seconds: number, errMsg?: string): Koa.Middleware`, `requestConcurrencyLimiter(url: string): Koa.Middleware`.
- `roles` (`runtime`) — `ADMIN = 10`, `USER = 1`, `GUEST = 0`, `BAN = -1`.
- `identity` (`runtime`) — `of(requestCtx): RequestIdentity`, `canAccessInstance(requestCtx, daemonId, instanceUuid): boolean`, read-only `accessPolicy: UserAccessPolicy`, `users: UserRecords | undefined`, and `stats: AuthStats`. It delegates to the installed guard when present.
- `guard` (`user`) — `guardRoute(route): Koa.Middleware`, `identify(requestCtx): RequestIdentity`, `canAccessInstance(requestCtx, daemonId, instanceUuid): boolean`, `canUpload(requestCtx): boolean`, `accessPolicy(): UserAccessPolicy`, `stats(): AuthStats`, optional `accounts` and `users`.
- `settingsForm` (`config`) — Registers settings in the generic plugin management UI. See [Settings forms](#settings-forms).
- `operations` (`runtime`) — `log(type, payload, level?): string`, `info(type, payload): string`, `warning(type, payload): string`, `error(type, payload): string`. `get(limit?): Promise<OperationLoggerItem[]>` and `getByInstance(instanceId, daemonId, limit?): Promise<OperationLoggerItem[]>`.
- `instances` (`instance`) — `getDetails(instances: readonly { instanceUuid: string, daemonId: string }[]): Promise<any[]>`. Deprecated `getByUuid(uuid, targetDaemonId?, advanced?): Promise<any>` is an account profile bridge. For profiles use the available `guard.accounts.getProfile`.
- `globals` (`runtime`) — Shared `map: Map<string, any>`, `set(key, value): void`, `get(key, defaultValue?): any`, `del(key): boolean`. Use a plugin-owned prefix for new keys.
- `remote` (`node`) — Read-only `services: PanelRemoteSubsystem`, `Request: new (service?: PanelRemoteNode) => PanelRemoteRequest` and `RequestTimeoutError: new (message: string) => Error`.
- `overview` (`runtime`) — `provide(provider: () => Record<string, unknown> | Promise<Record<string, unknown>>): Disposer`, `collect(): Promise<Record<string, unknown>>`. Contributions extend `GET /api/overview`. Use namespaced keys for plugin data.
- `plugins` (Panel host) — Inventory, lifecycle and npm operations. See [Backend plugin management](#backend-plugin-management).

`GuardedRoute` is `{ token?: boolean, level?: number | null, speedLimit?: boolean }`. Set the minimum role explicitly for a protected route. The validator takes `{ params?, query?, body? }`, each mapping required keys to `String`, `Number`, `Boolean`, `Date`, `Array` or `Object`. It rejects invalid input with HTTP 400 and normalizes accepted values in place. `instanceAccess` uses the request's `daemonId` and `uuid` query values. When a route uses a different shape, call `identity.canAccessInstance` with the resolved IDs. Use the current request's authenticated identity when forwarding a user's role to a daemon.

`RequestIdentity` contains `uuid`, `userName`, `role: number` and `elevated: boolean`. `UserAccessPolicy` contains the booleans `allowChangeCmd`, `canFileManager` and `allowJavaManager`. `AuthStats` contains the numeric `logined`, `illegalAccess`, `banips` and `loginFailed`. When present, `guard.accounts` offers `loginSuccess(requestCtx, userName): string` and optional `getProfile(uuid, targetDaemonId?, advanced?): Promise<any>`.

`UserRecords` has `size(): number`, `getInstance(uuid): AuthUser | undefined`, `getUserByUserName(userName): AuthUser | null`, `create(config): Promise<AuthUser>`, `edit(uuid, config): Promise<void>`, `deleteUserInstances(uuid: string | null, instanceIds: AuthUserInstanceRef[], allUsers?: boolean): Promise<void>`, and `unbindAllSso(): Promise<number>`. `AuthUserInstanceRef` is `{ instanceUuid: string, daemonId: string }`. `AuthUser` has `uuid`, `userName`, numeric `permission`, `instances: AuthUserInstanceRef[]`, and optional `loginTime`, `registerTime`, `apiKey`, `isInit`, `open2FA` and `secret`. Return a public profile or a deliberate projection when exposing account data.

`PanelRemoteSubsystem` exposes `services: ReadonlyMap<string, PanelRemoteNode>`, `getInstance(uuid): PanelRemoteNode | undefined`, `count(): { available: number, total: number }`, `changeDaemonLanguage(language): void`, `registerRemoteService(config)`, `newInstance(config)` (both `Promise<PanelRemoteNode>`), `edit(uuid, config): Promise<void>`, `deleteRemoteService(uuid): Promise<void>`, and `initConnectLocalhost(key?): Promise<PanelRemoteNode | undefined>`. Their `IRemoteService` input accepts optional `uuid`, `ip`, `port`, `prefix`, `remarks`, `apiKey`, `brand` and `remoteMappings`.

`PanelRemoteNode` has read-only `uuid`, `available` (connected and authenticated), and `config`. It exposes `connect()`, `disconnect()`, `refreshReconnect()` and `setLanguage(language?): Promise<unknown>`. Its config contains `ip`, `port`, `prefix`, `remarks`, `apiKey`, `brand`, and `remoteMappings: { from: { ip, port, prefix }, to: { ip, port, prefix } }[]`. It also exposes `addr` (`ip:port`), `canonicalPrefix`, `fullAddr`, and `getConvertedRemoteMappings()` with `{ addr, prefix }` for each endpoint. Call `new ctx.remote.Request(node).request<T>(event, data?, timeout = 6000, force = false): Promise<T>` for a correlated round trip. It resolves the response data and rejects on remote error, disconnect or timeout.

Operation log payloads have `operator_ip` and optional `operator_name`. Instance records also have `instance_id`, `daemon_id` and optional `instance_name`. The service adds `operation_id`, `operation_time`, `operation_level` (`info`, `warning` or `error`) and the type.

- `instance_start`, `instance_stop`, `instance_restart`, `instance_auto_restart`, `instance_update`, `instance_kill`, `instance_config_change`, `instance_create`, `instance_delete` — Instance fields
- `instance_crash` — Instance fields and numeric `exit_code`
- `instance_file_download_from_url` — Instance fields and optional `url`, `fileName`
- `instance_file_upload`, `instance_file_update` — Instance fields and optional `file`
- `instance_file_download`, `instance_file_delete` — Instance fields and required `file`
- `instance_task_create`, `instance_task_delete` — Instance fields and `task_name`
- `daemon_create`, `daemon_remove`, `daemon_config_change` — `daemon_id`
- `user_create`, `user_delete`, `user_config_change`, `sso_unbind` — `target_user_name`
- `user_login` — Boolean `login_result` and optional `login_method`
- `system_config_change` — Common operator fields

### Daemon backend context

- `settings` (`runtime`) — Read-only references `config: Config` and `version: string`, `defaults(): Config`, `save(): void`, `setLanguage(language): void`. Setting language also clears the bootstrap language preset.
- `storage` (`storage`) — Synchronous `store(category, uuid, object): void`, `load(category, classz, uuid): any`, `list(category): string[]`, `delete(category, uuid): void`, `writeFile(name, data): void`, `readFile(name): string`, and `readDir(dirName): string[]`.
- `settingsForm` (`config`) — Declares daemon settings editable through the panel. See [Settings forms](#settings-forms).
- `i18n` (`i18n`) — Read-only `$t: typeof i18next.t` and `define(messages: Record<string, Record<string, unknown>>): Disposer`.
- `koa` (`server`) — Read-only `app: Koa`, `use(middleware): Disposer`, `router(prefix?: string): Router`. Use the scoped methods for plugin HTTP routes.
- `websocket` (`server`) — Read-only Socket.IO `io: Server` for node connections.
- `middleware` (`runtime`) — Read-only Koa `uploadFileCheck` and `uploadSpeedLimit`. The server applies the upload checks ahead of its body parser.
- `protocol` (`server`) — Scoped daemon RPC and notifications, detailed below.
- `instances` (`instance`) — Read-only `subsystem`, `Instance`, `Config`, `Command`, `UpdateAction`, `InstallTask`, `fileManager(instanceUuid): DaemonFileManager`, `headers(url?): Record<string, string>`, and `commandStringToArray(text: string): string[]`.
- `instanceLifecycle` (`instance`) — `register(factory: (instance) => LifeCycleTask | undefined): Disposer`, `entries(): readonly LifeCycleTaskFactory[]`.
- `tasks` (`instance`) — Read-only `AsyncTask` base and `Center` registry. `register(taskName, registration: DaemonAsyncTaskRegistration): Disposer` and `get(taskName): DaemonAsyncTaskRegistration | undefined`.
- `presets` (`instance`) — `register(preset: string, factory: () => InstanceCommand): Disposer`, `entries(): ReadonlyMap<string, () => InstanceCommand>`. Factories run per instance after default presets are applied.
- `schedules` (`instance`) — `register(actionType: string, handler: (instance, payload: string) => void | Promise<void>): Disposer`, `get(actionType): handler | undefined`.
- `features` (`runtime`) — `add(feature: string): Disposer`, `has(feature): boolean`, `all(): Record<string, boolean>`. Flags are visible via `info/overview`.
- `overview` (`runtime`) — `provide(provider: () => Record<string, unknown> | Promise<Record<string, unknown>>): Disposer`, `collect(): Promise<Record<string, unknown>>`. Fields extend `info/overview`.
- `archive` (`runtime`) — Archive handling and ignore matching, detailed below.
- `transfer` (`runtime`) — Read-only `passports`, `downloads` and `sendFile(requestCtx, fileAbsPath): Promise<void>`.
- `backgroundTasks` (`runtime`) — Request-owned progress, lifecycle and cancellation, detailed below.
- `javaManager` (`instance`) — Java runtime management, detailed below.
- `files` (`file`) — Read-only `FileManager`, `uploads`, `getFileManager(instanceUuid): DaemonFileManager` and `getWindowsDisks(): string[]`.
- `plugins` (Daemon host) — Inventory, lifecycle and npm operations. See [Backend plugin management](#backend-plugin-management).

**Daemon RPC**

Use `protocol.on(event: string, handler: (request: RouterContext, data: any) => void): Disposer`. Handlers can be async. Use `protocol.use((event, request, data, next) => { ... }): Disposer` for middleware and invoke `next()` when the request may continue. `RouterContext` has `uuid: string | null`, `socket: Socket`, `session?` and `event?: string`. For replies use these service methods.

| Method                                                                                     | Behavior                                                                   |
| ------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------- |
| `response(request, data): void`                                                            | Sends a status-200 packet to the requesting socket on the request event.   |
| `responseError(request, error: Error \| string, config?: { disablePrint: boolean }): void` | Sends a status-500 packet with the error message on the request event.     |
| `error(request, event, error, config?): void`                                              | Sends a status-500 packet on a specified event.                            |
| `msg(request, event, data): void`                                                          | Sends a status-200 packet on a specified event to one socket.              |
| `broadcast(event, data): void`                                                             | Sends a status-200 packet with a null UUID to authenticated panel sockets. |

`protocol.ROLE` has `ADMIN = 10`, `USER = 1`, `GUEST = 0` and `BAN = -1`. `protocol.IGNORE` is the `[IGNORE_LOG]` marker for explicit log suppression. Let the protocol wrapper report a thrown handler error, or send an explicit error reply and return. Let the host manage daemon authorization. Add application-level checks for the operation and resources your plugin exposes. Use a namespaced event to avoid colliding with built-in handlers.

**Instance extensions**

- A lifecycle factory returns `{ name: string, status: number, start(instance): Promise<void>, stop(instance): Promise<void> }` or `undefined`. Use status `0` for stopped and `1` for started. The dispatcher creates lifecycle tasks per instance and the manager coordinates transitions and cleanup.
- A `DaemonAsyncTaskRegistration` is `{ type: string, create(instance, parameter?): IAsyncTask, requiresInstance?: boolean, requiredRole?: number }`. The `instance/asynchronous` RPC starts work by `taskName`. With `requiresInstance: false`, `create` receives `undefined` for the instance. `requiredRole` is an optional minimum role. `tasks.Center` has `addTask(task): void` (starts it), `getTask(taskId, type?): IAsyncTask | undefined` and `getTasks(type?): IAsyncTask[]`. Queries list active tasks first. Completed and failed tasks remain available for up to 10 minutes, with a shared limit of 128 recent results. Handle a missing task when polling by ID.
- Extend `tasks.AsyncTask` for a task with `taskId`, `type`, optional `errorInfo`, `start()`, `stop()`, `exec(instance, parameter?)`, `error(error)`, `wait()`, `status()` and `toObject()`. The first five methods return promises. Implement `onStart(): Promise<void>`, `onStop(): Promise<void>`, `onError(error): Promise<void>` and `toObject()` in the subclass. Status values are `STATUS_STOP = 0`, `STATUS_RUNNING = 1` and `STATUS_ERROR = -1`. Task events are `started`, `stopped` and `error`.
- The instance command base is `new instances.Command(info?)` with async `exec(instance)` and `stop(instance)`. The built-in preset names are `start`, `stop`, `restart`, `kill`, `update`, `refreshPlayers`, `command`, `resize` and `install`. The registry accepts custom strings. Keep custom preset names unique. `instance.execPreset(preset, parameter?)` invokes the selected command.
- The subsystem exposes `getInstance(uuid)`, `getInstances()`, `exists(uuid)`, `getInstanceDataDir()`, `createInstance(config, persistence = true, uuid?)`, `addInstance(instance)`, and `removeInstance(uuid, deleteFile)` for lookup and persistence. Relevant instance members include `instanceUuid`, `config`, `status(value?)`, `parameters(config, persistence = true)`, `hasCwdPath()`, `absoluteCwdPath()`, `print(data)`, `println(level, text)`, and `getPreset`, `setPreset`, `clearPreset` and `execPreset`. The host owns the subsystem and process handover lifecycle.
- `new instances.UpdateAction(instance)` represents an instance update task. `new instances.InstallTask(instanceName, targetLink?, buildParams?, currentInstance?, downloadOptions?)` implements download, extraction, progress, cancellation and installation. The options are `{ fileName?: string, sha256?: string, hashMismatchMessage?: string, headers?: Record<string, string>, timeout?: number, sourceLabel?: string }`. Subclasses can implement `installationConfig()` and `install()`. Progress has `percentage`, `downloadedBytes`, `totalBytes`, `speed` (bytes per second) and `eta` (seconds).
- Daemon features currently advertised by the instance plugin are `instances`, `instanceBackup`, `javaManager`, `javaManagerMsl`, `minecraftInstall`, `modManager` and `modInstallTasks`. Use a capability flag or an optional service check before exercising a feature on a node.

**Files, archives and transfers**

- `new files.FileManager(topPath?, fileCode?)` and `files.getFileManager(instanceUuid)` return a `DaemonFileManager`. Its documented methods are `check(destPath): boolean`, `checkPath(fileNameOrPath): boolean`, `toAbsolutePath(fileName?): string`, `readFile(fileName): Promise<string>`, `writeFile(fileName, data): Promise<boolean>`, and `unzip(sourceZip, destDir, code?): Promise<boolean>`. The class has `checkFileName(fileName): boolean`. Keep instance paths within the selected instance's working directory.
- `files.uploads.getUploads(): Map<string, DaemonUploadTask>`, `get(id): DaemonUploadTask | undefined`, and `exit(): Promise<void>`. An upload task exposes read-only `cwd`, `path`, `size`, `received: readonly { start: number, end: number }[]`, and `writer.stop()`.
- `archive.compress(targetZip, files: string[], fileCode?, cwd?): Promise<boolean>`, `decompress(zipPath, dest, fileCode?): Promise<boolean>`, `listArchiveEntries(archivePath, fileCode?): Promise<ArchiveEntryInfo[]>`, `decompressWithProgress(archivePath, dest, onProgress?: (percent: number) => void, fileCode?): Promise<boolean>`, and `check7zipStatus(): Promise<boolean>`. `ArchiveEntryInfo` has `name`, `size`, `compressedSize`, `time` and `type` (numeric). Read-only `sevenZipPath` and `zipTimeoutSeconds` report runtime tool settings.
- `new archive.GitignoreMatcher(content, baseDir, whitelistMode = false)` exposes `isIgnored(filePath, isDirectory = false): boolean`, `isWhitelistMode(): boolean`, and `getRules(): { pattern: string, negate: boolean, dirOnly: boolean, anchored: boolean }[]`.
- `transfer.passports.registerMission(password, mission)`, `getMission(password, missionName): Mission | null` and `deleteMission(password)` manage the shared `missions` map. A mission has `name`, `parameter`, `start` and `end` (epoch milliseconds), optional `count` and optional `isDeleted`. It is valid only for the named action and its time window. Keep passports scoped to the authorized transfer.
- `transfer.downloads.downloadFromUrl(url, targetPath, fallbackUrl?, options?: { ifIdle?: boolean, overwrite?: boolean, userAgent?: string }): Promise<void>`, `stop(targetPath?): boolean`, `downloadingCount: number` and `task: { path: string, total: number, current: number, status: number, error?: string } | null`. Use `ifIdle` for independent transfers that should leave active work alone.

**Background work and Java**

- `backgroundTasks.runRequest<T>(event, data, work: () => T): T` scopes known host task events to the authenticated owner forwarded by the panel. `follow<T>(promise): Promise<T>` tracks work that outlives the response. `progress(read, cancel?)` registers a progress reader returning `{ current: number, total: number, cancellable?: boolean }` and an optional cancellation callback. `fail(error)` marks the active task failed. `list(owner)`, `cancel(owner, id): boolean`, `clear(owner)` and the `changed` emitter with `{ owner, tasks }` support owner-specific state. Task snapshots have `id`, `instanceUuid`, `kind`, `name`, `state`, `startedAt`, `updatedAt`, `current`, `total`, optional `error` and a `cancellable` flag. States are `running`, `completed`, `failed` and `cancelled`.
- `javaManager.list(): IJavaRuntime[]`, `getJava(id): IJavaRuntime | undefined`, `exists(id): boolean`, `getJavaDataDir(): string`, `getJavaDownloadUrl(info): Promise<string | undefined>`, `getAvailableVersions(): Promise<JavaCatalog>`, `startInstall(version): Promise<IJavaRuntime>`, `addJava(info): void`, `updateJavaInfo(info): void`, `getJavaRuntimeCommand(id): Promise<string>` and `removeJava(id): Promise<boolean>`. `IJavaRuntime` is `{ info: IJavaInfo, path: string, usingInstances: string[] }`. `IJavaInfo` has `fullname`, `installTime`, `downloading`, optional `path`, `progress` and `error`. The three methods taking `info` also require `name` and accept `version?`. `JavaCatalog` is `{ platform: "windows" | "linux" | "mac", arch: "x64" | "arm64", versions: string[] }`.

### Settings forms

Inject `settingsForm` from the `config` plugin and register with `settingsForm.declare(declaration): Disposer`. The form is associated with the calling Cordis scope's plugin ID. Declare field labels at read time using the active locale.

```ts
type Values = Record<string, unknown>;
type SettingsPage = { id: string; title: string };
type SettingOption = { value: string | number | boolean; label: string };

interface SettingField {
  page?: SettingsPage;
  key?: string;
  type: "string" | "color" | "text" | "number" | "boolean" | "select" | "list" | "link";
  title: string;
  description?: string;
  placeholder?: string;
  unit?: string;
  min?: number;
  max?: number;
  options?: SettingOption[];
  secret?: boolean;
  visibleWhen?: string | string[];
  route?: string;
  fields?: SettingField[];
  maxItems?: number;
  itemTitleKey?: string;
  listEditor?: "inline" | "dialog";
  addLabel?: string;
  editLabel?: string;
  removeLabel?: string;
  required?: boolean;
}
interface PanelSettingField extends SettingField {
  control?: "slider";
  asyncOptions?: boolean;
  fileUpload?: boolean;
  fields?: PanelSettingField[];
}
interface SettingsDeclaration<Field extends SettingField> {
  page?(): SettingsPage;
  restartRequired?: boolean;
  fields(): Field[];
  defaults?(): Values;
  reset?(): void | Promise<void>;
  read(): Values | Promise<Values>;
  write(values: Values): void | Promise<void>;
}
interface PanelSettingsDeclaration extends SettingsDeclaration<PanelSettingField> {
  loadFields?(): Promise<PanelSettingField[]>;
  loadOptions?(key: string): Promise<{ options: SettingOption[]; value?: string } | null>;
}
```

- `page` on a declaration is a fallback for fields without a page. `text` is multiline. `secret` masks a string input. `link` uses `route` and has no value. `visibleWhen` accepts a truthy field name or `name=value`, with arrays requiring every condition. `list` is an array of objects with nested field definitions and a default maximum of 100 items.
- Numeric bounds are inclusive and values must be finite. Boolean fields take booleans, static selects take an exact option value, and textual fields take strings. With panel `asyncOptions` and `loadOptions`, validate the submitted string against the current choices in `write`. Panel `fileUpload` can use the installed file dialog.
- `declare` supports multiple sections for one plugin. `declared(): string[]`, `canReset(id): boolean`, `read(id): Promise<{ id: string, fields: SettingField[], values: Values } | null>`, `write(id, values): Promise<PluginChangeResult>`, and `reset(id): Promise<PluginChangeResult>` are available on both sides. The panel also exposes `readOptions(id, key)` with the same result as `loadOptions`.
- The service validates values before writing. Multiple declared sections are merged for reads and the service attempts to roll back attempted sections if a later write fails. Supply `reset` or `defaults` for reset support. Persist plugin-owned settings in the plugin's store. A manifest `configFields` schema is the fallback when the plugin has no declaration.

### Backend plugin management

Both `ctx.plugins` services have these properties and methods.

```ts
type PluginState =
  | "disabled"
  | "pending"
  | "loading"
  | "active"
  | "failed"
  | "unloading"
  | "restart-required";

interface PluginChangeResult {
  saved: boolean;
  application: "applied" | "pending" | "failed" | "restart-required";
  error?: string;
}
interface NpmPackageUpdate {
  name: string;
  version: string;
  pluginId?: string;
  runtime?: boolean;
}
interface NpmUpdateBatchOptions {
  updates: NpmPackageUpdate[];
  registry?: string;
  reloadAfter?: Promise<void>;
}
interface NpmUpdateBatchResult {
  results: (NpmPackageUpdate & { error?: string })[];
  restartRequired: boolean;
}
interface NpmRuntimeRecord {
  name: string;
  side: "panel" | "daemon";
  version: string;
}
interface NpmRuntimeUpdateService {
  readonly installed: NpmRuntimeRecord | null;
  check(): Promise<(NpmRuntimeRecord & { latestVersion: string }) | null>;
  update(options: {
    version: string;
    reloadAfter?: Promise<void>;
  }): Promise<NpmRuntimeRecord & { restartRequired: boolean }>;
}
```

- `loaded` — Read-only array of loader entries, including entries with startup errors. Each entry has `manifest`, `directory`, `folder`, optional `packageRoot`, `entry`, `backendRevision`, `restartRequired`, `fork` and `error?: Error`.
- `runtime`, `restartPending` — Optional `NpmRuntimeUpdateService` and boolean restart indicator.
- `inventory()` — Returns installed records, including disabled ones.
- `versions?()` — Returns cached copies of `{ id: string, version?: string, dual: boolean }` for all installed plugins, including disabled ones. Use this for frequent version checks. The host refreshes the cache after plugin changes and reloads. Older hosts only provide `inventory()`.
- `setEnabled(id, enabled)` — Persists and reconciles enablement, returning the side's record.
- `configure(id, config)` — Validates and saves an object or restores the package default with `null`. Returns the side's record.
- `configuration(id)` — Returns the manifest settings schema `{ id, fields, values }`.
- `install({ name, version?, pluginId?, registry?, reloadAfter? })` — Returns a promise of the side's installed record. The registry is a one-off override.
- `updateBatch(options: NpmUpdateBatchOptions)` — Returns `Promise<NpmUpdateBatchResult>`. Installs the batch before a single runtime restart when needed.
- `remove(id)` — Unloads and removes an npm package and returns `Promise<void>`.
- `reload()` — Reconciles the installed graph and returns a promise of the read-only loader entries.
- `runExclusive<T>(operation: () => Promise<T>)` — Serializes plugin changes and returns `Promise<T>`. Use the service's own queued methods directly from outside a change callback.
- `waitForDisposal()` — Returns `Promise<void>` for tracked cleanup.
- `frontendManifest()` — Panel only. Returns browser entries including an internal `frontendDirectory` stripped from HTTP output.
- `deferRestartUntil(response: Promise<void>)` — Panel only. Delays a restart until the current response can finish.

`PanelPluginRecord` and `DaemonPluginRecord` share `id`, optional `packageName`, `version`, `description`, `priority`, `error`, `missingDependencies` and `result`, plus `state`, `enabled`, `dual`, `running` and `removable`. Panel records have `sides: { backend: boolean, frontend: boolean }`. Daemon records have `hasEntry: boolean` and optional `name`. Management HTTP and RPC inventories add `hasSettings` and `canResetSettings`. Treat `result.saved` and `result.application` as separate facts.

Each runtime keeps user overrides in its own `data/plugin-overrides.json` with `{ version: 1, plugins: { [id]: { enabled?: boolean, config?: Record<string, unknown> } } }`. Use the service or management UI to write it. The essential backends `i18n`, `storage`, `runtime`, `server`, and panel `console` are protected by plugin management. Core network and storage configuration can be saved for the next restart. Use the host's lifecycle methods and settings UI for those changes.

## Built-in frontend modules and feature services

Use the browser specifiers shown here. Each provider must be installed on the panel and enabled. The browser import map exposes exactly the keys in each installed provider's `elementspanel.panel.frontendExports`. Declare the provider's ID in `frontendInject` when importing its modules. A plugin that is optional at runtime should be reached through a service instead of a static import.

### Console modules

Prefix every subpath in this table with `@elementspanel/epanel-plugin-console/`. Entries marked as types are TypeScript contracts. The import map targets the compiled modules.

- `assets/daemon_connection_error` — Default asset URL.
- `components/ActionButton`, `components/ActionRipple`, `components/AppDialog`, `components/CardPanel`, `components/CopyButton`, `components/DesktopDialog`, `components/Editor`, `components/Empty`, `components/FadeUpAnimation`, `components/LineOption`, `components/Loading`, `components/PageToolbar`, `components/TargetSelectionList`, `components/fc/WarningDialog` — Default Vue component in each module.
- `components/fc` — `useSelectInstances`, `useCmdAssistantDialog`, `usePortEditDialog`, `useVolumeEditDialog`, `useDockerEnvEditDialog`, `useDockerLabelEditDialog`, `useDockerCapabilityEditDialog`, `useDockerDeviceEditDialog`, `openLoadingDialog`, `openInstanceTagsEditor`, `useDeleteInstanceDialog`, `openNodeSelectDialog`, `openDockerVersionSelectDialog`. Several require the instance provider.
- `components/interface` — Type `TagInfo`.
- `config/const` — `GLOBAL_INSTANCE_NAME`, `GLOBAL_INSTANCE_UUID`, `PERMISSION_MAP`.
- `config/router` — `ROLE`, `originRouterConfig`, `router`, and types `RouterMetaInfo`, `RouterConfig`. Register new routes through `ctx.routes`.
- `hooks/useAppRouters` — `useAppRouters` for shell routing and menu state.
- `hooks/useDialog` — `useDialog`, `usePromiseDialog`.
- `hooks/useDesktopWindowActivity` — `useDesktopWindowActivity`, `provideDesktopWindowActivity`, and type `DesktopWindowActivity`.
- `hooks/useGenerateStartCmd` — `useStartCmdBuilder`.
- `hooks/useInstance` — The instance category constants, `INSTANCE_TYPE_TRANSLATION`, `INSTANCE_CONFIGS`, `useInstanceMoreDetail`, `useInstanceInfo`, `getInstanceConfigByType`, `verifyEULA`, and types `InstanceMoreDetail`, `InstanceConfigs`. Resolves the optional instance provider at use time.
- `hooks/useInstanceActionAvailability` — `hasInstanceContext`, `isScopedInstance`, `hasNodeFeature`, `instanceConfig`, `isMinecraftInstance`.
- `hooks/useInstanceTag` — `useInstanceTags`, `useInstanceTagTips`, `useInstanceTagSearch`.
- `hooks/useKeyboardEvents` — `useKeyboardEvents`.
- `hooks/useMountComponent` — `useMountComponent`.
- `hooks/useOverviewChart` — `useLineChart`, `useSimpleChart`, and type `LineChartData`.
- `hooks/useOverviewInfo` — `useOverviewInfo`, and types `ComputedOverviewResponse`, `ComputedNodeInfo`.
- `hooks/usePolling` — `usePolling`.
- `hooks/usePointerDrag` — `usePointerDrag`.
- `hooks/useRemoteNode` — `useRemoteNode`, and types `ComputedNodeInfo`, `RemoteNodeDetail`, `RemoteNodeHook`.
- `hooks/useSchedule` — `useSchedule`.
- `hooks/useScreen` — `useScreen`.
- `hooks/useServerConfig` — `useServerConfig`.
- `hooks/useSocketIo` — `makeSocketIo`, `testSocketConnection`, `useSocketIoClient`, `SocketStatus`.
- `hooks/useThemeSwitch` — `useThemeSwitch`.
- `hooks/useXhrPollError` — `useXhrPollError`.
- `hooks/widgets/quickStartFlow` — `useQuickStartFlow`, `QUICKSTART_ACTION_TYPE`, `QUICKSTART_METHOD`.
- `services/apis` — `panelStatus`, `settingInfo`, `setSettingInfo`, `overviewInfo`, `remoteInstances`, all the node calls below and the user calls below, including `isUserPluginLoaded` and the type `SsoPublicConfig`.
- `services/apis/appearance` — `getAppearance`, `resolveBackgroundImage`, and type `PanelAppearance`.
- `services/apis/envImage` — `imageList`, `getNetworkModeList`, `containerList`, `getImagePlatforms`, `getDockerHubImagePlatforms`.
- `services/apis/instance` — `remoteInstances`, `getInstanceInfo`, `openInstance`, `stopInstance`, `restartInstance`, `killInstance`, `updateInstance`, `updateInstanceConfig`, `updateAnyInstanceConfig`, `uploadAddress`, `uploadInstanceFile`, `createInstance`, `createAsyncTask`, `queryAsyncTask`, `getConfigFileList`, `getConfigFile`, `updateConfigFile`, `batchStart`, `batchStop`, `batchKill`, `batchRestart`, `batchDelete`, `scheduleList`, `scheduleDelete`, `scheduleCreate`, and type `InstancePluginApi`.
- `services/apis/operationLog` — `logInstanceCrash`, `logInstanceAutoRestart`.
- `services/apis/upload` — `uploadFile` for panel appearance assets.
- `services/apis/user` — All the user API calls below, `isUserPluginLoaded`, and types `ApiCall`, `UserPluginApi`, `SsoPublicConfig`.
- `stores/useAppConfigStore` — `useAppConfigStore` for reactive theme and panel appearance.
- `stores/useAppStateStore` — `useAppStateStore` for user/session state, access policy and auth status.
- `stores/useAppToolsStore` — `useAppToolsStore`.
- `stores/useDefineApi` — `useDefineApi<Params, Result>(baseConfig?)`, described below.
- `tools/array` — `arrayFilter`, `arrayUnique`, and type `ConditionFilterItem`.
- `tools/common` — `sleep`, `loadingIconFc`, `getDescriptionByTitle`, `jsonToMap`, `toUnicode`, `dockerPortsParse`, `dockerPortsArray`, `isInt`, `padZero`, `getUsageColor`.
- `tools/copy` — `toCopy`.
- `tools/desktopNotice` — `notifyDesktop`, `notifyDesktopError`, and types `DesktopNoticeType`, `DesktopNoticeInput`.
- `tools/dom` — `findParentWithClass`, `closeAppLoading`, `setLoadingTitle`, `setAppLoadingError`.
- `tools/fileSize` — `convertFileSize`.
- `tools/memory` — `formatMemoryUsage`.
- `tools/nodes` — `computeNodeName`.
- `tools/permission` — `permission2number`, `number2permission`.
- `tools/protocol` — `parseIp`, `mapDaemonAddress`, `parseForwardAddress`, `daemonWsAddressToHttp`, `deleteWebsocketHeader`, `deleteHttpHeader`, `daemonWsAddressToWs`, and type `RemoteMappingEntry`.
- `tools/randId` — `generateRandomString`, `getRandomId`.
- `tools/safe` — `markdownToHTML` for sanitized markup.
- `tools/string` — `removeTrail`.
- `tools/time` — `parseTimestamp`, `dayjsToTimestamp`, `timestampToDayjs`.
- `tools/validator` — `emptyValueValidator`, `isNumberValidator`, `getValidatorErrorMsg`, `reportValidatorError`, `reportErrorMsg`, `isLocalNetworkIP`, `PASSWORD_REGEX`.
- `tools/vuetifyModal` — `Modal` and types `ModalOptions`, `ModalHandle`.
- `tools/vuetifyToast` — `message`, `notification`, `destroyAll`, and type `ToastOptions`.
- `types` — Types `JsonData`, `MapData`, `InstanceRuntimeInfo`, `InstanceDetail`, `NodeStatus`, `Settings`, `ImageInfo`, `DockerNetworkModes`, `ContainerInfo`, `QuickStartTemplate`, `QuickStartPackages`, `LabelValueOption`, `MountComponent`, `Schedule`, `ScheduleAction`, `NewScheduleTask`, `ScheduleTaskForm`, `PanelStatus`, `FilterOption`.
- `types/const` — `AppTheme`, `THEME_KEY`, `THEME_AUTO_MIGRATED_KEY`, `CARD_FIXED_HEIGHT`, `TERMINAL_CODE`, `INSTANCE_STATUS_CODE`, `INSTANCE_STATUS`, `INSTANCE_CRASH_TIMEOUT`, `defaultDockerfile`, `jdk8Dockerfile`, `ubuntu22Dockerfile`, `jdk17Dockerfile`, `jdk8DockerfileCN`, `ubuntu22DockerfileCN`, `jdk17DockerfileCN`, `ScheduleActionTypeEnum`, `ScheduleTypeEnum`, `defaultDockerConfig`, `defaultInstanceJavaConfig`, `defaultInstanceInfo`, `defaultQuickStartPackages`, `SEARCH_ALL_KEY`, and types `ScheduleActionType`, `ScheduleType`, `ScheduleCreateType`.
- `types/fileManager` — Types `DataType`, `ArchiveEntry`, `OperationForm`, `Breadcrumb`, `FileStatus`, `Permission`, `DownloadFileConfigItem`, `BatchChmodResultItem`, `BatchChmodResult`.
- `types/operationLog` — `OperationLoggerItem` and the common and per-operation payload types. The backend operation table above specifies the record discriminator and fields.
- `types/table` — Type `TableColumn`.
- `types/user` — Types `UserInstance`, `BaseUserInfo`, `EditUserInfo`, `LoginUserInfo`.

`useDefineApi<Params, Result>(baseConfig?)` returns a factory. Call the factory to obtain `{ isLoading, state, isReady, execute(config?) }`. `execute` takes the typed `Params` merged with Axios request options and returns `Promise<Ref<Result | undefined>>` for that call. Supply query inputs in `params` and bodies in `data`. `forceRequest` refreshes without caching and `errorAlert` enables error feedback. The console client carries the current session token and resolves leading-slash API URLs relative to the panel base. Reuse it for authenticated panel requests.

### i18n and instance modules

- `@elementspanel/epanel-plugin-i18n` — `LANGUAGE_KEY = "LANGUAGE"`, `toStandardLang(language?)`, `getI18nInstance(): I18n`, `getSupportedLanguageOptions()`, `getSupportLanguages()`, `searchSupportLanguage(language)`, `setLanguage(language, reload = true)`, `getCurrentLang()`, `isCN()`, `isEN()`, and `$t(...args): string` (also `t`).
- `@elementspanel/epanel-plugin-instance/api` — The instance and environment calls listed under the console API modules, plus `minecraftServers`, `minecraftVersions`, `minecraftBuilds`, `createMinecraftInstance`, `minecraftInstallCapability`, and type `InstanceDeleteResult`.
- `@elementspanel/epanel-plugin-instance/hooks/useInstance` — The instance category constants, `INSTANCE_TYPE_TRANSLATION`, `INSTANCE_CONFIGS`, `useInstanceMoreDetail(info)`, `useInstanceInfo({ instanceId?, daemonId?, autoRefresh?, instanceInfo? })`, `getInstanceConfigByType(type)`, `verifyEULA(instanceId, daemonId)`, and types `InstanceMoreDetail`, `InstanceConfigs`. The optional `instanceInfo` is a Vue ref.

### Feature service members

- `user.api` contains `loginUser`, `loginPageInfo`, `logoutUser`, `userInfoApi`, `userInfoApiAdvanced`, `getUserInfo`, `deleteUser`, `addUser`, `editUserInfo`, `updateUserInstance`, `setUserApiKey`, `updatePassword`, `bind2FA`, `confirm2FA`, `queryUsername`, `ssoConfig`, `ssoBindLogin`, `ssoBindCurrent`, `ssoUnbind`. The console also exposes `isUserPluginLoaded(): boolean`.
- `node.api` contains `remoteNodeList`, `editNode`, `addNode`, `deleteNode` and `connectNode`. `node.useRemoteNode({ poll? })` returns `response`, `remoteNodes`, `operationForm`, `currentStatus`, `refreshLoading`, `refresh`, `addNode(data)`, `deleteNode(uuid)` and `updateNode(uuid, data)`.
- `instance.api` matches the public instance API module. `instance.modApi` contains `getMcVersionsApi`, `modListApi`, `toggleModApi`, `deleteModApi`, `getModInfoApi`, `getModBatchInfoApi`, `searchModsApi`, `getModVersionsApi`, `downloadModApi`, `stopTransferApi` and `getModConfigFilesApi`. Its `hooks` include the public instance hook exports plus `useInstanceTags`, `useInstanceTagTips`, `useInstanceTagSearch`, `useQuickStartFlow`, its two quick-start enums, `useSchedule`, `useServerConfig` and `useStartCmdBuilder`.
- `instance.components` contains `CmdAssistantDialog`, `CreateInstanceForm`, `InstanceDetail`, `DeleteInstanceDialog`, `DockerCapabilityDialog`, `DockerDeviceDialog`, `DockerPortDialog`, `DockerVersionSelectDialog`, `NodeSelectDialog`, `SelectInstances` and `TagsDialog`. `instance.openConsole(instance, daemonId)` reports whether Desktop opened the instance console.
- `terminal.api` contains `setUpTerminalStreamChannel` and `getInstanceOutputLog`. Each takes `params: { uuid: string, daemonId: string }`. Stream setup returns `{ addr, password, prefix, remoteMappings, terminalSettings? }` and the output log returns a string. `terminal.useTerminal()` returns `events`, `state`, `isRunning`, `isBuys` (the existing busy flag), `isStopped`, `terminal`, `socketAddress`, `isConnect`, `isGlobalTerminal`, `isDockerMode`, `execute`, `initTerminalWindow`, `sendCommand`, `writeOutputHistory` and `clearTerminal`. `terminal.useCommandHistory()` returns `recentHistory`, `commandInputValue`, `setHistory`, `getHistory`, `resetHistorySelection`, `clickHistoryItem` and `handleHistorySelect`.
- `file.api` contains `fileList`, `previewArchive`, `getFileStatus`, `addFolder`, `touchFile`, `deleteFile`, `copyFile`, `moveFile`, `compressFile`, `downloadFromUrl`, `uploadAddress`, `uploadFile`, `uploadFilePiece`, `downloadAddress`, `fileContent`, `changePermission` and `changePermissionBatch`. `useFileManager` provides selection, navigation, file operations and transfers. Use the shared upload queue for visible progress and cancellation. The `UploadFiles` constructor takes `(tempId, file: File, url, password, options)`.

## HTTP and Socket.IO interfaces

Treat the configured panel or daemon prefix as part of its base URL. The panel JSON API uses `{ status: number, data: T, time: number }` with an epoch-millisecond timestamp. The panel's protocol middleware handles thrown HTTP errors. Static assets, the plugin manifest, streams, binary responses, redirects and empty success responses use their own transport semantics. The daemon Koa server has its own routes and response formats.

For authenticated browser calls use the console API client and its session cookies, `X-Requested-With: XMLHttpRequest` and `Authorization: Bearer <session-token>`. Routes with API-key support accept `X-Request-API-Key` and the legacy `apikey` query parameter. The legacy query aliases `daemon_id` and `remote_uuid` are normalized to `daemonId`. Send current names from new code. Browser route permissions control UI visibility. Enforce equivalent permissions and resource access in the backend.

Both Socket.IO servers use `<prefix>/socket.io`. A daemon RPC request sends `{ uuid, data }` on its event. A response is `{ uuid, status, event, data }` with the same UUID and status `200` or `500`. Notifications generally have a null UUID. Use the panel's `remote.Request` for panel-to-daemon calls. When working with a terminal or file transfer use the dedicated authorized channel or transfer passport issued by the panel.

### Plugin configuration HTTP

Every route in this table requires the panel administrator role. Local routes are under `/api/plugins`, and remote routes are under `/api/plugins/node`. A remote call takes the `daemonId` query parameter unless it is listing target nodes.

- `GET /api/plugins`, `GET /api/plugins/node/plugins` — Installed inventory with settings flags.
- `PUT /api/plugins/enabled`, `PUT /api/plugins/node/enabled` — Body `{ id, enabled }`. Returns the updated record with application status.
- `DELETE /api/plugins`, `DELETE /api/plugins/node` — Query `id`, optional `removeConfig=true`. Returns `{ removed: true }`.
- `POST /api/plugins/npm/install`, `POST /api/plugins/node/npm/install` — Body `{ name, version? }`. Returns the installed record.
- `GET /api/plugins/settings`, `GET /api/plugins/node/settings` — Query `id`. Returns a settings schema or null.
- `PUT /api/plugins/settings`, `PUT /api/plugins/node/settings` — Query `id` and a settings object in the body. Returns a change result.
- `POST /api/plugins/settings/reset`, `POST /api/plugins/node/settings/reset` — Query `id`. Returns a change result.
- `GET /api/plugins/settings/options` — Query `id` and `key`. Returns panel asynchronous options or null.
- `GET /api/plugins/groups`, `GET /api/plugins/node/groups` — Returns group records `{ id, name, pluginIds: string[] }[]`.
- `PUT /api/plugins/groups`, `PUT /api/plugins/node/groups` — Body `{ groups }`. Returns normalized groups. Panel groups are per caller and daemon groups are stored on the node.
- `GET /api/plugins/remarks`, `PUT /api/plugins/remarks` — Optional query `daemonId`. GET returns per-caller remarks. PUT accepts and returns an entry `{ id, remarks }`.
- `GET /api/plugins/node/list` — Returns target records `{ uuid, remarks, ip, port, available }[]`.

### Plugin market HTTP

The market routes are administrator-only and require the `market` plugin. The paths below are relative to `/api/market`.

- `GET /plugin/list`, `GET /plugin/installed`, `GET /plugin/updates` — Optional query `daemonId`. Returns catalogue, installation state or available updates respectively.
- `GET /plugin/detail` — Query `pluginId`, optional `version` and `daemonId`. Returns detail, releases and the selected version.
- `GET /plugin/icon` — Query `pluginId` and optional `version`. Returns `{ dataUrl: string | null }`.
- `GET /plugin/package` — Query `pluginId` and optional `version`. Returns `{ name, version, sides }`.
- `GET /plugin/nodes`, `GET /plugin/targets` — Returns nodes or eligible target records. Targets require query `pluginId`.
- `POST /plugin/install` — Body `{ pluginId, name, version?, panel?, daemonIds? }`. Returns restart and per-node failure information.
- `DELETE /plugin/uninstall` — Query `pluginId`, optional target selection `panel`, `daemonIds`, and `removeConfig`. Returns removal status, restart status and failed targets.
- `POST /plugin/update` — Body `{ pluginId, version, panel: boolean, daemonIds: string[] }`.
- `POST /runtime/update` — Body `{ side: "panel" | "daemon", version, daemonIds: string[] }`.
- `POST /plugin/update-batch` — Body `{ updates }` of up to 2000 entries, each `{ pluginId, version, panel, daemonIds, runtime?: "panel" | "daemon" }`. Returns per-entry results and errors.
- `GET /plugin/restart-status` — Returns `{ processId, restarting, ready }`. Mutating responses can include `panelRestart: { processId }` identifying the worker being replaced.

`PluginUpdateResult` has `pluginId`, `installedVersion?`, `updatedTargets`, `failedTargets` and `restartRequired`. Targets contain `label`, `currentVersion` and optional `daemonId`. The updates list includes `plugins`, optional `checkFailed`, and `uncheckedNodes: { daemonId, label }[]`. An available update contains `pluginId`, `name`, `displayName`, `version`, `targets` and optional `runtime`. Market releases include npm dependency and peer ranges, `frontendDependencies` and side-specific compatibility when supplied.

### Other built-in panel HTTP

These routes exist when the owning plugin and its dependencies are active. `ALL` denotes a Koa `router.all` registration. Common instance-scoped requests use query `daemonId` and `uuid`, with exceptions shown below. Follow the installed provider's role, ownership and capability checks. The client API factories above use the same routes.

- `/api/overview` — GET at the base returns panel version, required daemon version, process and system information, auth stats, remote count and node details plus overview contributions. GET `/appearance` returns title, logo and background settings. POST `/upload_assets` uploads a multipart appearance asset and returns its URL. GET and PUT `/setting` read and update panel system settings.
- `/api/overview` Desktop — GET `/desktop_settings` reads desktop appearance. GET and POST `/desktop_layout` read and save the caller's layout.
- `/api/overview` operation logs — GET `/instance_operation_logs` takes query `daemonId`, `instanceId` and optional `limit`. POST `/instance_crash` and `/instance_auto_restart` take body `{ daemonId, instanceId, instanceName? }`, with optional `exitCode` for crash.
- `GET /api/monitor/operation_logs` — Administrator-wide operation history. Optional query `limit` from 1 through 200 with default 20.
- `/api/auth` session — ALL `/status` returns language, version-change and UI policy. ALL `/login_info` returns login information. POST `/login` takes `{ username, password, code? }`. GET `/logout`, GET `/token`, and GET at the base handle logout, the current token, and the profile respectively. Profile lookup accepts `advanced?` and administrator-only target `uuid?`.
- `/api/auth` accounts — POST at the base creates an account from `{ username, password, permission }`. PUT at the base edits `{ uuid, config }`. DELETE at the base takes an array of UUIDs. GET `/overview` lists account summaries for administrators. GET `/search` takes `userName`, `page`, `page_size` and `role`. PUT `/update` accepts `{ passWord, isInit? }`. PUT `/api` takes `{ enable }` to manage the current API key. GET `/query_username` takes `username`.
- `/api/auth` 2FA and settings — POST `/bind2fa` prepares enrollment. POST `/confirm2fa` takes `{ enable, TOTPCode }`. GET and PUT `/settings` read and write authentication configuration.
- `/api/auth/sso` — GET `/config`, `/authorize`, `/callback`. POST `/bind` with `{ username, password, code? }`. POST `/bind-current` links the current session. PUT `/unbind` with `{ uuid }`. Authorization and callback use browser redirects.
- `ALL /api/auth/proxy` — Administrator HTTP forwarding route with query `target` and optional `method`.
- `/api/service` — GET `/remote_services_list`, `/remote_services_system`, and `/remote_services` read node information. POST `/remote_service` registers a node with `ip`, `port`, `apiKey` and optional connection metadata. PUT and DELETE `/remote_service` target query `uuid`. GET `/link_remote_service` reconnects query `uuid`. GET `/remote_service_instances` takes `daemonId`, `page`, `page_size`, optional `instance_name`, `status`, and JSON `tag`. It returns paged instances and `allTags`.
- `/api/tasks` — GET at the base returns `{ tasks, unavailable }` for the caller. POST `/cancel` takes `{ daemonId, id }`. DELETE at the base clears finished tasks for the caller. GET `/stream-ticket` returns `{ ticket, expiresAt }` for the panel socket's `auth.ticket`.
- `/api/instance` — GET at the base returns instance details. POST creates an instance from the configuration and query `daemonId`. PUT updates the scoped instance configuration. DELETE takes `daemonId` and body `{ uuids: string[], deleteFile: boolean }` and returns per-instance results. POST `/upload` creates an instance and issues an upload passport using query `daemonId`, `upload_dir` and a configuration body. POST `/multi_open`, `/multi_stop`, `/multi_restart`, `/multi_kill` take `{ instanceUuid, daemonId }[]`. ALL `/forward` is an authorized forwarding route.
- `/api/instance/minecraft` — GET `/servers`, GET `/versions` with `server`, and GET `/builds` with `server`, `version`. GET `/capability` takes `daemonId`. POST at the base takes `daemonId` and body `{ selection, config }` to start installation and returns instance and task identifiers.
- `/api/protected_instance` operations — ALL `/open`, `/stop`, `/command`, `/restart`, `/kill` operate on the target. `/command` takes query `command`. PUT `/instance_update` accepts the instance settings allowed by the current role.
- `/api/protected_instance` async work — POST `/asynchronous` takes `task_name` and the task's parameter object in the body. ALL `/stop_asynchronous` and `/query_asynchronous` accept the task ID in the body. A query may also specify `task_name`.
- `/api/protected_instance` files and terminal — POST `/process_config/list` checks body `{ files: string[] }`. GET and PUT `/process_config/file` use query `fileName` and `type`. PUT takes the parsed configuration as the body. POST `/stream_channel` returns the terminal passport. GET `/outputlog` returns a text tail with optional `size`.
- `/api/protected_instance` backup — GET `/backup` lists `{ name, size, time }[]`. DELETE `/backup` and POST `/backup/restore` require query `backupName`.
- `/api/protected_schedule` — GET lists schedules. POST accepts `{ name, count, time, actions, type, replaceName? }`. DELETE takes `task_name`. Actions have `type` and `payload`. Built-in types are `delay`, `command`, `stop`, `start`, `restart`, `kill`, plus `backup` when supplied. Schedule modes are interval 1, cycle 2 and specified time 3.
- `/api/environment` — GET, POST and DELETE `/image` list, create or delete images for query `daemonId`. POST takes `{ dockerFile, name, tag }`. DELETE takes `imageId`. GET `/containers` accepts optional `imageId`. GET `/networkModes` lists modes. POST `/image_platforms` and `/dockerhub_image_platforms` take `{ imageName }`.
- `/api/java_manager` — GET `/list` and `/catalog`, POST `/add`, `/download`, `/using`, DELETE `/delete`. Use query `daemonId` and `instanceId` where an instance is in scope. Bodies are `{ name, path }` for add, `{ name, version }` for download and `{ id }` for using and delete.
- `/api/mod` catalogue — GET `/mc_versions`, GET `/info?hash=…`, POST `/batch_info` with `{ hashes }`, GET `/search` with `query` and optional source, version, type, loader, environment and pagination, GET `/versions` with `projectId` and optional `source`.
- `/api/mod` instance operations — GET `/list` accepts optional `page`, `pageSize`, `folder`. GET `/config_files` takes `modId`, `type`. POST `/toggle`, `/delete`, `/download`, `/stop_transfer` take `daemonId`, `uuid` and `fileName` in the body. Downloads add `url` and optional `projectType`, `fallbackUrl`. Stop transfer takes `type: "download" | "upload"` and optional `uploadId`.
- `/api/files` reads — GET `/status` reports active work and disks. GET `/list` accepts `target`, `page`, `page_size`, and optional `file_name` filter. GET `/preview` takes `target` and optional `code`, returning `{ items, total }`.
- `/api/files` edits — PUT at the base takes `{ target, text? }` for reading or editing text. DELETE at the base takes `{ targets: string[] }`. POST `/touch` and `/mkdir` take `{ target }`. POST `/copy` and PUT `/move` take source and destination pairs in `targets`. PUT `/chmod` takes `{ chmod, deep, target }` and PUT `/chmod_batch` uses `targets`, returning batch counts and item results.
- `/api/files` transfers — POST `/compress` takes `{ type, targets, source, code }`. POST `/download_from_url` takes `{ url, file_name }`. ALL `/download` and `/upload` take `file_name` or `upload_dir` and return `{ password, addr, remoteMappings }`.

The browser Socket.IO task stream emits `tasks/update` with `{ daemonId, nodeName, tasks, unavailable }` and `tasks/availability` with `{ unavailable }`. The node plugin handles stream authentication and task visibility. Node and instance IDs remain explicit in UI state across both shell modes.

### Daemon HTTP

The daemon's server responds at `ALL /` with its index page. The `file` plugin serves these routes relative to the node base. Use the panel's transfer calls to obtain the node address, mapping and appropriate passport. The file API's upload helpers handle multipart and chunked requests.

- `GET /download/:key/:fileName` — Authorized file stream.
- `POST /upload/:key` — Authorized multipart upload. Query can include `unzip`, `code` and `overwrite`.
- `POST /upload-new/:key` — Opens or resumes a chunked file with query `filename`, `size`, optional `unzip`, `code`, `overwrite`, or stops it via `stop`. Start response includes `{ status: 200, data: { id, received } }`.
- `POST /upload-piece/:id` — Writes a multipart chunk with query `offset`.

### Daemon RPC event catalogue

The input column refers to the request's `data`. Events below require their owning plugins. Names prefixed by `stream/` belong to a terminal session. The panel manages authentication and authorized instance access before forwarding requests.

- `auth` — The panel authenticates the daemon connection with the configured key. Replies with a boolean.
- `connection` — Server-generated lifecycle notification for a new Socket.IO connection.
- `passport/register` — `{ name, password, parameter, count? }` creates a time-limited passport. Replies `true`.
- `info/overview` — Returns node version and brand, system and process data, public runtime config, feature flags and registered overview contributions.
- `info/setting` — Accepts a node settings patch, including `language`, `portRangeStart`, `portRangeEnd` and `portAssignInterval`.
- `node/mappings` — Accepts `{ remoteMappings }` for initial migration and returns the stored mappings.
- `tasks/list`, `tasks/clear` — `{ owner }` reads or clears the owner's task history.
- `tasks/cancel` — `{ owner, id }` returns whether the task was cancelled.
- `plugin/list` — Inventory with settings flags.
- `plugin/capabilities` — `{ api, restarting, batchUpdates, runtimeUpdates, runtime }`.
- `plugin/enabled` — `{ id, enabled }` returns the updated record.
- `plugin/remove` — `{ id, removeConfig? }` returns `{ removed: true }`.
- `plugin/reload` — Reloads the installed graph and returns inventory.
- `plugin/config`, `plugin/config/reset` — `{ id }` returns a settings schema or a reset result respectively.
- `plugin/config/write` — `{ id, values }` returns a change result.
- `plugin/groups`, `plugin/groups/write` — The first reads groups. The second takes `{ groups }` and returns normalized groups.
- `plugin/npm/install` — `{ name, pluginId?, version?, registry? }` returns the installed record.
- `plugin/npm/uninstall` — `{ pluginId, removeConfig? }` returns `{ removed: true, pluginId }`.
- `plugin/npm/update-batch` — `{ updates: NpmPackageUpdate[], registry? }` returns `NpmUpdateBatchResult`.
- `runtime/check`, `runtime/update` — Check returns a runtime update record or null. Update takes `{ version }` and returns the installed runtime with restart status.
- `instance/select` — `{ page, pageSize, condition: { instanceName?, status?, tag? } }` returns paged data and tags.
- `instance/overview`, `instance/section`, `instance/detail` — Overview returns basic instance records. Section takes `{ instanceUuids }` and returns matching summaries. Detail takes `{ instanceUuid }` and returns the instance's status, configuration, runtime data and optional process details.
- `instance/new`, `instance/update` — New takes the instance config directly and returns its ID and config. Update takes `{ instanceUuid, config }` and returns `{ instanceUuid }`.
- `instance/open`, `instance/stop`, `instance/restart`, `instance/kill` — `{ instanceUuids: string[], disableResponse? }` operates on a batch. A successful reply includes `instanceUuid` and `instances: { instanceUuid, nickname }[]`.
- `instance/command`, `instance/forward` — Command takes `{ instanceUuid, command, disableResponse? }`. Forward takes `{ instanceUuid, forward: boolean }` to add or remove the connection's stream subscription.
- `instance/delete`, `instance/delete-directory` — Delete takes `{ instanceUuids, deleteFile }` and returns removal results. Delete-directory takes `{ instanceUuid }` and returns `{ instanceUuid, deleted: true }` when successful.
- `instance/asynchronous`, `instance/stop_asynchronous`, `instance/query_asynchronous` — Start takes `{ instanceUuid, taskName, parameter, role }`. Stop takes `{ instanceUuid, parameter: { taskId } }`. Query can use `taskName` and `parameter.taskId`. Replies use task snapshots or booleans according to the operation. Built-in registrations include `minecraft_install` and `instance_backup`.
- `instance/process_config/list`, `instance/process_config/file` — List takes `{ instanceUuid, files }`. File uses `{ instanceUuid, fileName, type, config? }` and reads or writes the parsed format.
- `instance/outputlog` — `{ instanceUuid, size? }` returns an output tail.
- `instance/backup/list`, `instance/backup/delete`, `instance/backup/restore` — All take `instanceUuid`. Delete and restore add `backupName`.
- `schedule/list`, `schedule/register`, `schedule/delete` — List takes `{ instanceUuid }`. Register takes the schedule including `instanceUuid` and optional `replaceName`. Delete takes `{ instanceUuid, name }`.
- `environment/images`, `environment/containers`, `environment/networkModes` — Return node Docker inventory, containers and network modes.
- `environment/new_image`, `environment/del_image`, `environment/image_platforms` — Create takes `{ dockerFile, name, tag }`. Delete takes `{ imageId }`. Platform lookup takes `{ imageName }`.
- `java_manager/list`, `java_manager/catalog`, `java_manager/add`, `java_manager/download`, `java_manager/using`, `java_manager/delete` — List and catalogue return Java runtime records and platform versions. Add takes `{ name, path }`, download `{ name, version }`, using `{ instanceId, id }`, delete `{ id }`.
- `instance/mods/list`, `instance/mods/toggle`, `instance/mods/delete`, `instance/mods/config_files` — All take `instanceUuid`. List accepts `page?`, `pageSize?` and `folder?`. Toggle and delete take `fileName`. Config files uses `modId`, `type` and optional `fileName`.
- `instance/mods/install`, `instance/mods/install_task`, `instance/mods/install_status` — Installation takes `{ instanceUuid, url, fileName, type, fallbackUrl? }`. Task installation also accepts `overwrite?`. Status takes `{ instanceUuid, taskId }`.
- `file/list`, `file/status`, `file/preview` — All take `instanceUuid`. List adds `target`, `page`, `pageSize` and `fileName?`. Preview adds `target` and optional `code`.
- `file/touch`, `file/mkdir`, `file/create-text`, `file/remove-file`, `file/edit` — Take `{ instanceUuid, target }`. Create-text requires `text`. Edit accepts optional `text` and returns text or success.
- `file/copy`, `file/move`, `file/delete` — Take `{ instanceUuid, targets }`, with source and destination pairs for copy and move and paths for delete.
- `file/chmod`, `file/chmod_batch` — Take `instanceUuid`, `chmod` and `deep`, plus `target` or `targets`. Batch returns `{ success, failed, total, results }`.
- `file/compress`, `file/download_from_url`, `file/download_stop` — All take `instanceUuid`. Compress adds `source`, `targets`, `type`, `code`. URL download adds `url`, `fileName`, optional `fallbackUrl` and `ifIdle`. Stop download adds `fileName`.
- `stream/auth`, `stream/detail` — Authenticate with `{ password }` from the panel's terminal passport. Detail returns the instance snapshot bound to the stream.
- `stream/input`, `stream/write`, `stream/resize` — Terminal sends `{ command }`, `{ input }` or `{ w, h }` respectively within the authorized instance stream.

Daemon notifications include `tasks/update` with `{ owner, tasks }`, and the instance stream events `instance/stdout`, `instance/stopped`, `instance/crashed`, `instance/opened`, `instance/failure` and `instance/auto_restarted`. Output carries `{ instanceUuid, text }`. Other instance notifications carry `{ instanceUuid, instanceName }`, with `exitCode` for stopped or crashed and `restartCount` for an automatic restart.

## Configuration and localization

- The panel's `SystemConfig` groups `httpPort`, `httpIp`, `prefix`, `reverseProxyMode`, `reverseProxyHeader`, `dataPort`, `forwardType`, `crossDomain`, `gzip`, `maxCompress`, `maxDownload`, `zipType`, `language`, `redisUrl`, `ssl`, `sslPemPath`, and `sslKeyPath`. Appearance adds `pageTitle`, `logoImage`, `logoImagePerTheme`, `logoImageLight`, `logoImageDark`, `backgroundImage`, `backgroundImagePerTheme`, `backgroundImageLight`, `backgroundImageDark`, and `backgroundImageBlur`. Omitted theme-specific images inherit the shared setting.
- The daemon's `Config` contains network and startup fields `version`, `ip`, `port`, `prefix`, `remoteMappings`, `key`, `language`, `followPanelLanguage`, `whiteListPanelIp`, `whiteListPanelIps`, `ssl`, `sslPemPath`, `sslKeyPath`. File and transfer fields include `maxFileTask`, `maxZipFileSize`, `maxFileEditSizeMiB`, `uploadSpeedRate`, `downloadSpeedRate` and `maxDownloadFromUrlFileCount`. Port assignment uses `allocatablePortRange`, `currentAllocatablePort`, and `portAssignInterval`.
- Daemon instance defaults include `defaultInstancePath`, `defaultJavaDataPath`, `instanceBackupPath`, `instanceBackupFormat`, `instanceBackupCompressionLevel`, `instanceBackupMaxSize`, `outputBufferSize`, `enableSoftShutdown`, `softShutdownSkipDocker`, `softShutdownWaitSeconds`, `instanceAutoRestartResetSeconds`, `instanceLogMaxSizeKB`, `instanceDiskCheckIntervalSeconds`, `instanceStopTimeoutSeconds`, `instanceStopForceKill`, `instanceScheduleMaxTasks` and `instanceScheduleMaxActions`.
- Instance configurations use `nickname`, `type`, `tag`, `category`, `basePort`, `cwd`, `startCommand`, `stopCommand`, `updateCommand`, `runAs`, `processType: "general" | "docker"`, `actionCommandList`, `ie`, `oe`, `fileCode`, `crlf`, `createDatetime`, `lastDatetime`, `endTime`, and nested `java`, `terminalOption`, `eventTask`, `docker`, `pingConfig`, `extraServiceConfig`. RCON can include `enableRcon`, `rconIp`, `rconPort` and `rconPassword`. The public console `defaultInstanceInfo`, `defaultDockerConfig` and `defaultInstanceJavaConfig` provide defaults for browser forms. Preserve saved and unrecognized fields when making a partial update.
- Register plugin translations through `ctx.i18n.define({ [locale]: { [key]: value } })` on the sides that use them. Use all-uppercase keys beginning with `TXT_CODE_` and include the plugin name in new keys. Add every string to all language files in the applicable i18n catalogue. The host locale keys are `en_us`, `zh_cn`, `zh_tw`, `ja_jp`, `es_es`, `fr_fr`, `ru_ru`, `ko_kr`, `de_de`, `pt_br`, `th_th` and `tr_tr`. Browser code calls `ctx.i18n.translate(...)` or the public `t(...)`. Backend code calls `ctx.i18n.$t(...)`. Translation registrations are removed with the scope.
- Use `<VCard :title="t('TXT_CODE_PLUGIN_DIALOG_TITLE')">` for Vuetify dialog titles. Keep comments short and in English. Preserve existing version numbers unless the user explicitly requests a version change. When maintaining the source repository, keep the `common` and `frontend` package versions intact, preserve the checks in `.github/workflows/webpack.yml`, and update this prompt when the plugin interface changes. Add tests only for a requested or material regression case.

## Implementation examples

These are alternative entry files for a workspace whose confirmed ID is `example`. Supply local structural types for the services used, or the matching repository types if available. The scaffold uses `any` at each entry boundary.

`panel/src/frontend.ts`

```ts
import { defineComponent, h } from "vue";

export const inject = ["i18n", "routes"];

export function apply(ctx: any) {
  const ExamplePage = defineComponent({
    setup: () => () => h("div", ctx.i18n.translate("TXT_CODE_COMMON_DATA_OVERVIEW"))
  });

  ctx.routes.add({
    name: "example.page",
    path: "/example",
    component: ExamplePage,
    meta: { permission: 10 }
  });
}
```

Put real user-facing labels in the plugin's locale catalogues. Use a lazy Vue route component when its page is large.

`panel/src/backend/index.ts`

```ts
export const inject = ["koa", "middleware", "roles"];

export function apply(ctx: any) {
  const router = ctx.koa.router("/api/example");
  const permission = ctx.middleware.permission({ level: ctx.roles.ADMIN });
  router.get("/status", permission, (request: any) => {
    request.body = { ready: true };
  });
}
```

`daemon/src/backend/index.ts`

```ts
export const inject = ["protocol", "features"];

export function apply(ctx: any) {
  ctx.features.add("example.status");
  ctx.protocol.on("example/status", (request: any) => {
    ctx.protocol.response(request, { ready: true });
  });
}
```

For a dual plugin, inject `remote` in the panel backend and resolve the intended node with `ctx.remote.services.getInstance(daemonId)`. After authorization, use `new ctx.remote.Request(node).request<{ ready: boolean }>("example/status")` to bridge the admin route to the daemon. Handle absent or unavailable nodes before forwarding. The browser calls the panel route with the console client.

## Verify the workspace

1. Confirm selected halves, paths, dependency declarations and `elementspanel.id` against the confirmed plugin type and the installed runtime manifests.
2. Run the targeted workspace build and inspect each selected `plugin.json`, emitted entry, generated CSS list, and declared frontend imports. Check that each bare browser import has a matching host or provider module.
3. Inspect the tarball with `npm pack --workspace <package-name> --dry-run --ignore-scripts`. Check that the package carries the required entries, chunks and assets and keeps runtime data, secrets and local build dependencies outside the tarball.
4. Report the workspace path, plugin ID, chosen type, the build and packaging checks performed, and how the user can enable the built plugin on the intended sides.

When the matching source checkout is available, compare the installed manifests with the contracts in `core/frontend/src/plugin/{sdk,context,loader}.ts`, `core/panel/src/app/plugin/{context,guard,loader}.ts`, `core/daemon/src/plugin/{context,loader}.ts`, `core/common/src/plugin_{manifest,contract,npm}.ts` and `core/common/global.d.ts`. Built-in browser exports are declared in each provider's `plugins/<id>/package.json`. The feature's `panel/src/api.ts` or subfeature `api.ts` gives its typed browser request arguments, and the corresponding `src/backend` routers define the actual HTTP or Socket.IO behavior. Workspace commands and output formats come from `packages/init-elementspanel/workspace.cjs` and `packages/init-elementspanel/templates/scripts/build.cjs`.
