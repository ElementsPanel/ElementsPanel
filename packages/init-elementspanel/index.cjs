const { existsSync } = require("node:fs");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { registerHooks } = require("node:module");
const metadata = require("./package.json");
const { createTranslator, normalizeLanguage } = require("./i18n.cjs");
const {
  detectPackageManager,
  formatManagerCommand,
  installArgs,
  isModernYarn,
  managerCommand,
  managerLabel,
  runManager,
  viewArgs
} = require("./package-manager.cjs");
const { selectMenu, textPrompt, withSpinner } = require("./select.cjs");

const modes = ["full", "panel", "daemon"];
const defaultPorts = { panel: 23333, daemon: 24444 };

function parsePort(value, side, language) {
  const t = createTranslator(language);
  const port = /^\d+$/.test(String(value)) ? Number(value) : NaN;
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error(t("TXT_CODE_INIT_PORT_INVALID", { side }));
  return port;
}

function parseArgs(argv) {
  const languageIndex = argv.lastIndexOf("--language");
  const language = languageIndex < 0 ? undefined : normalizeLanguage(argv[languageIndex + 1]);
  const t = createTranslator(language);
  if (languageIndex >= 0 && !language) throw new Error(t("TXT_CODE_INIT_LANGUAGE_INVALID"));
  const options = {
    language,
    mode: undefined,
    directory: undefined,
    panelPort: undefined,
    daemonPort: undefined,
    install: undefined,
    yes: false,
    updatePlugins: false,
    help: false
  };
  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index];
    if (["--help", "-h"].includes(argument)) options.help = true;
    else if (["--yes", "-y"].includes(argument)) options.yes = true;
    else if (argument === "--update-plugins") options.updatePlugins = true;
    else if (argument === "--language") {
      options.language = normalizeLanguage(argv[++index]);
      if (!options.language) throw new Error(t("TXT_CODE_INIT_LANGUAGE_INVALID"));
    } else if (argument === "--install") options.install = true;
    else if (argument === "--no-install") options.install = false;
    else if (["--panel-port", "--daemon-port"].includes(argument)) {
      const side = argument === "--panel-port" ? "panel" : "daemon";
      options[`${side}Port`] = parsePort(argv[++index], side, language);
    } else if (argument === "--template") {
      options.mode = argv[++index];
      if (!modes.includes(options.mode)) throw new Error(t("TXT_CODE_INIT_TEMPLATE_INVALID"));
    } else if (argument.startsWith("-"))
      throw new Error(t("TXT_CODE_INIT_OPTION_UNKNOWN", { argument }));
    else if (options.directory !== undefined) throw new Error(t("TXT_CODE_INIT_SINGLE_DIRECTORY"));
    else options.directory = argument;
  }
  return options;
}

function detectSystemLanguage() {
  const languages = {
    en: "en_us",
    ja: "ja_jp",
    es: "es_es",
    fr: "fr_fr",
    ru: "ru_ru",
    ko: "ko_kr",
    de: "de_de",
    pt: "pt_br",
    th: "th_th",
    tr: "tr_tr"
  };
  const candidates = [
    process.env.LC_ALL,
    process.env.LC_MESSAGES,
    process.env.LANG,
    process.env.LANGUAGE
  ];
  try {
    candidates.push(Intl.DateTimeFormat().resolvedOptions().locale);
  } catch {
    // Keep the English fallback when the system locale cannot be resolved.
  }
  for (const candidate of candidates) {
    if (!candidate) continue;
    for (const locale of candidate.split(":")) {
      const parts = locale.trim().split(/[.:@]/, 1)[0].replace(/-/g, "_").toLowerCase().split("_");
      if (parts[0] === "zh")
        return parts.some((part) => ["tw", "hk", "mo", "hant"].includes(part)) ? "zh_tw" : "zh_cn";
      if (Object.hasOwn(languages, parts[0])) return languages[parts[0]];
    }
  }
  return "en_us";
}

async function validateDestination(directory, language) {
  const t = createTranslator(language);
  const destination = path.resolve(directory);
  // Never replace an existing installation, its data, or a non-empty project.
  let entries;
  try {
    const stat = await fs.lstat(destination);
    if (!stat.isDirectory() || stat.isSymbolicLink())
      throw new Error(t("TXT_CODE_INIT_DIRECTORY_INVALID"));
    entries = await fs.readdir(destination);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    entries = [];
  }
  if (entries.some((entry) => entry !== ".git"))
    throw new Error(t("TXT_CODE_INIT_DIRECTORY_NOT_EMPTY", { directory: destination }));
  return destination;
}

function validatePorts(mode, panelPort, daemonPort, language) {
  const t = createTranslator(language);
  const ports = {
    panel: parsePort(panelPort ?? defaultPorts.panel, "panel", language),
    daemon: parsePort(daemonPort ?? defaultPorts.daemon, "daemon", language)
  };
  if (mode === "full" && ports.panel === ports.daemon)
    throw new Error(t("TXT_CODE_INIT_PORTS_CONFLICT"));
  return ports;
}

function modeChoices(t) {
  return [
    { value: "full", label: t("TXT_CODE_INIT_MODE_FULL") },
    { value: "panel", label: t("TXT_CODE_INIT_MODE_PANEL") },
    { value: "daemon", label: t("TXT_CODE_INIT_MODE_DAEMON") }
  ];
}

async function promptOptions(options, prompt) {
  const useMenu = typeof prompt.select === "function";
  options.language = options.language ?? (detectSystemLanguage().startsWith("zh") ? "zh" : "en");
  const t = createTranslator(options.language);
  if (options.directory !== undefined)
    await validateDestination(options.directory, options.language);
  while (options.directory === undefined) {
    const input = useMenu
      ? await prompt.text({ title: t("TXT_CODE_INIT_DIRECTORY_TITLE"), placeholder: "my-panel" })
      : undefined;
    const answer = (
      input ? input.value : await prompt.question(t("TXT_CODE_INIT_DIRECTORY_PROMPT"))
    ).trim();
    try {
      options.directory = await validateDestination(answer || "my-panel", options.language);
      input?.mark("done", options.directory);
    } catch (error) {
      if (input?.mark) input.mark("error", error.message);
      else console.error(error.message);
    }
  }
  const choices = {
    1: "full",
    2: "panel",
    3: "daemon",
    full: "full",
    panel: "panel",
    daemon: "daemon"
  };
  if (useMenu && !options.mode) {
    options.mode = await prompt.select({
      title: t("TXT_CODE_INIT_MODE_TITLE"),
      options: modeChoices(t),
      hint: t("TXT_CODE_INIT_SELECT_HINT"),
      defaultIndex: 0
    });
  }
  while (!options.mode) {
    const answer =
      (await prompt.question(t("TXT_CODE_INIT_MODE_PROMPT"))).trim().toLowerCase() || "1";
    options.mode = Object.hasOwn(choices, answer) ? choices[answer] : undefined;
    if (!options.mode) console.error(t("TXT_CODE_INIT_MODE_INVALID"));
  }
  for (const side of ["panel", "daemon"]) {
    if (options.mode !== "full" && options.mode !== side) continue;
    const key = `${side}Port`;
    while (options[key] === undefined) {
      const input = useMenu
        ? await prompt.text({
            title: t("TXT_CODE_INIT_PORT_TITLE", { side }),
            placeholder: String(defaultPorts[side])
          })
        : undefined;
      const answer = (
        input
          ? input.value
          : await prompt.question(
              t("TXT_CODE_INIT_PORT_PROMPT", { side, port: defaultPorts[side] })
            )
      ).trim();
      try {
        const port = parsePort(answer || defaultPorts[side], side, options.language);
        const otherSide = side === "panel" ? "daemon" : "panel";
        if (options.mode === "full" && port === options[`${otherSide}Port`])
          throw new Error(t("TXT_CODE_INIT_PORTS_CONFLICT"));
        options[key] = port;
        input?.mark("done", String(port));
      } catch (error) {
        if (input?.mark) input.mark("error", error.message);
        else console.error(error.message);
      }
    }
  }
  validatePorts(options.mode, options.panelPort, options.daemonPort, options.language);
  if (useMenu && options.install === undefined) {
    options.install = await prompt.select({
      title: t("TXT_CODE_INIT_INSTALL_TITLE"),
      options: [
        { value: true, label: t("TXT_CODE_INIT_INSTALL_YES") },
        { value: false, label: t("TXT_CODE_INIT_INSTALL_NO") }
      ],
      hint: t("TXT_CODE_INIT_SELECT_HINT"),
      defaultIndex: 0
    });
  }
  while (options.install === undefined) {
    const answer = (await prompt.question(t("TXT_CODE_INIT_INSTALL_PROMPT"))).trim().toLowerCase();
    if (["", "y", "yes", "是"].includes(answer)) options.install = true;
    else if (["n", "no", "否"].includes(answer)) options.install = false;
    else console.error(t("TXT_CODE_INIT_CONFIRM_INVALID"));
  }
  return options;
}

function developmentScripts(mode) {
  return {
    dev:
      mode === "full"
        ? "epanel dev --with-daemon"
        : mode === "panel"
        ? "epanel dev"
        : "epanel-daemon dev",
    ...(mode === "full" ? { "dev:panel": "epanel dev", "dev:daemon": "epanel-daemon dev" } : {})
  };
}

function projectManifest(directory, mode, versions, language) {
  const t = createTranslator(language);
  if (!modes.includes(mode)) throw new Error(t("TXT_CODE_INIT_MODE_UNKNOWN", { mode }));
  const dependencies = {};
  if (mode !== "daemon") dependencies["@elementspanel/panel"] = versions.panel;
  if (mode !== "panel") dependencies["@elementspanel/daemon"] = versions.daemon;
  const scripts = {
    start:
      mode === "full"
        ? "epanel start --with-daemon"
        : mode === "panel"
        ? "epanel start"
        : "epanel-daemon start",
    ...developmentScripts(mode)
  };
  if (mode === "full") {
    scripts["start:panel"] = "epanel start";
    scripts["start:daemon"] = "epanel-daemon start";
  }
  return {
    name:
      path
        .basename(directory)
        .toLowerCase()
        .replace(/[^a-z0-9._-]+/g, "-")
        .replace(/^[._-]+/, "") || "elementspanel-instance",
    private: true,
    workspaces: ["external/*"],
    scripts: {
      ...scripts,
      "update:plugins": "init --update-plugins",
      postinstall: "epanel-workspace install",
      setup: "epanel-workspace setup",
      build: "epanel-workspace build",
      pub: "epanel-workspace publish"
    },
    engines: metadata.engines,
    dependencies,
    devDependencies: { [metadata.name]: metadata.version }
  };
}

const VERSION_PATTERN = /^\d+\.\d+\.\d+(?:-[\da-z.-]+)?(?:\+[\da-z.-]+)?$/i;

function parseManagerOutput(manager, stdout) {
  const parsed = JSON.parse(stdout);
  // Yarn classic wraps the package document in an inspect envelope.
  if (manager.name === "yarn" && parsed && parsed.type === "inspect" && parsed.data)
    return parsed.data;
  return parsed;
}

function lookupDetails(t, spec, manager, args, cause) {
  const lines = [
    t("TXT_CODE_INIT_VERSION_LOOKUP_PACKAGE", { package: spec }),
    t("TXT_CODE_INIT_MANAGER", { manager: managerLabel(manager) })
  ];
  lines.push(
    t("TXT_CODE_INIT_VERSION_LOOKUP_COMMAND", {
      command: formatManagerCommand(manager, args)
    })
  );
  const status = cause?.signal || cause?.code;
  if (status !== undefined && status !== null && status !== "")
    lines.push(t("TXT_CODE_INIT_VERSION_LOOKUP_STATUS", { status }));
  const output = `${cause?.stderr || ""}\n${cause?.stdout || ""}`.trim();
  if (output) lines.push(t("TXT_CODE_INIT_VERSION_LOOKUP_OUTPUT", { output: output.slice(-4000) }));
  lines.push(t("TXT_CODE_INIT_VERSION_LOOKUP_HINT"));
  return lines;
}

function lookupError(message, details, cause) {
  const error = new Error([message, ...details].join("\n"));
  error.cause = cause;
  return error;
}

let pnpmLookupDirectory;
// pnpm 12 rejects commands when a parent project pins another package manager.
async function pnpmLookupCwd() {
  if (pnpmLookupDirectory) return pnpmLookupDirectory;
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "epanel-init-"));
  const npmrc = path.join(process.cwd(), ".npmrc");
  try {
    await fs.copyFile(npmrc, path.join(directory, ".npmrc"));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  pnpmLookupDirectory = directory;
  return directory;
}

let yarnLookupDirectory;
function hasProject() {
  let directory = process.cwd();
  while (true) {
    if (existsSync(path.join(directory, "package.json"))) return true;
    const parent = path.dirname(directory);
    if (parent === directory) return false;
    directory = parent;
  }
}

// Yarn Berry resolves `yarn npm info` against an existing project.
async function yarnLookupCwd() {
  if (yarnLookupDirectory) return yarnLookupDirectory;
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "epanel-init-"));
  await fs.writeFile(
    path.join(directory, "package.json"),
    `${JSON.stringify({ name: "epanel-init-lookup", private: true, version: "0.0.0" }, null, 2)}\n`
  );
  await fs.writeFile(path.join(directory, ".yarnrc.yml"), "nodeLinker: node-modules\n");
  await fs.writeFile(path.join(directory, "yarn.lock"), "");
  yarnLookupDirectory = directory;
  return directory;
}

async function lookupDirectory(manager) {
  if (manager.name === "pnpm") return pnpmLookupCwd();
  // Keep the current project so Yarn reuses its registry configuration.
  if (manager.name === "yarn" && isModernYarn(manager) && !hasProject()) return yarnLookupCwd();
  return undefined;
}

async function packageMetadata(name, version, language) {
  const t = createTranslator(language);
  const manager = detectPackageManager();
  const lookupCwd = await lookupDirectory(manager);
  let spec = `${name}@${version}`;
  let args = viewArgs(manager, spec);
  const run = async () => {
    try {
      return await runManager(manager, args, {
        cwd: lookupCwd,
        encoding: "utf8",
        timeout: 30_000,
        windowsHide: true
      });
    } catch (cause) {
      throw lookupError(
        t("TXT_CODE_INIT_VERSION_LOOKUP_FAILED", { name }),
        lookupDetails(t, spec, manager, args, cause),
        cause
      );
    }
  };
  let execution = await run();
  let result;
  try {
    result = parseManagerOutput(manager, execution.stdout);
  } catch (cause) {
    throw lookupError(
      t("TXT_CODE_INIT_VERSION_LOOKUP_UNREADABLE", { reason: cause.message }),
      lookupDetails(t, spec, manager, args, {
        stdout: execution.stdout,
        stderr: execution.stderr
      }),
      cause
    );
  }
  // Yarn classic reports the tag itself for `pkg@latest`; resolve it first.
  if (manager.name === "yarn" && !VERSION_PATTERN.test(result?.version)) {
    const tag = version && !VERSION_PATTERN.test(version) ? version : "latest";
    const resolved = result?.["dist-tags"]?.[tag];
    if (typeof resolved === "string") {
      spec = `${name}@${resolved}`;
      args = viewArgs(manager, spec);
      execution = await run();
      try {
        result = parseManagerOutput(manager, execution.stdout);
      } catch (cause) {
        throw lookupError(
          t("TXT_CODE_INIT_VERSION_LOOKUP_UNREADABLE", { reason: cause.message }),
          lookupDetails(t, spec, manager, args, {
            stdout: execution.stdout,
            stderr: execution.stderr
          }),
          cause
        );
      }
    }
  }
  const resolvedVersion = result?.version;
  if (typeof resolvedVersion !== "string" || !VERSION_PATTERN.test(resolvedVersion)) {
    throw lookupError(
      t("TXT_CODE_INIT_VERSION_LOOKUP_INVALID", {
        name,
        version: String(resolvedVersion ?? "unknown")
      }),
      lookupDetails(t, spec, manager, args, {
        stdout: execution.stdout,
        stderr: execution.stderr
      })
    );
  }
  return result;
}

function resolveBuiltinPlugins(mode, versions, language) {
  return withSpinner(createTranslator(language)("TXT_CODE_INIT_VERSION_LOOKUP_LOADING"), () =>
    fetchBuiltinPlugins(mode, versions, language)
  );
}

async function fetchBuiltinPlugins(mode, versions, language) {
  const t = createTranslator(language);
  const selected = ["panel", "daemon"].filter((side) => mode === "full" || mode === side);
  const runtimes = Object.fromEntries(
    await Promise.all(
      selected.map(async (side) => [
        side,
        await packageMetadata(`@elementspanel/${side}`, versions?.[side] || "latest", language)
      ])
    )
  );
  const names = new Set();
  for (const [side, runtime] of Object.entries(runtimes)) {
    const plugins = runtime.elementspanel?.plugins;
    if (!plugins || typeof plugins !== "object" || Array.isArray(plugins))
      throw new Error(t("TXT_CODE_INIT_PLUGIN_CATALOGUE_MISSING", { side }));
    for (const [id, name] of Object.entries(plugins)) {
      if (
        !/^[a-z][a-z0-9_-]{1,63}$/.test(id) ||
        typeof name !== "string" ||
        !/^@elementspanel\/epanel-plugin-[a-z0-9_-]+$/.test(name)
      )
        throw new Error(t("TXT_CODE_INIT_PLUGIN_CATALOGUE_INVALID", { side }));
      names.add(name);
    }
  }
  const packages = new Map(
    await Promise.all(
      [...names].map(async (name) => [name, await packageMetadata(name, "latest", language)])
    )
  );
  const builtinPlugins = {};
  for (const side of selected) {
    builtinPlugins[side] = {};
    const runtime = runtimes[side];
    for (const [id, name] of Object.entries(runtime.elementspanel.plugins)) {
      const plugin = packages.get(name);
      if (plugin.elementspanel?.id !== id || !plugin.elementspanel[side])
        throw new Error(t("TXT_CODE_INIT_PLUGIN_METADATA_INVALID", { side, name }));
      if (side === "panel") {
        const { frontendCompatibilityError } = require("./frontend-modules.cjs");
        if (
          frontendCompatibilityError(runtime, plugin, {
            requireMetadata: true,
            resolvePlugin: (name) => packages.get(name)
          })
        )
          throw new Error(
            createTranslator(language)("TXT_CODE_INIT_PLUGIN_ASSETS_MISMATCH", { name })
          );
      }
      builtinPlugins[side][id] = { name, version: plugin.version };
    }
  }
  return {
    versions: Object.fromEntries(selected.map((side) => [side, runtimes[side].version])),
    builtinPlugins
  };
}

function serviceManifest(side, plugins, original = {}) {
  const dependencies = { ...original.dependencies };
  const mappings = { ...original.elementspanel?.plugins };
  for (const [id, { name, version }] of Object.entries(plugins || {})) {
    dependencies[name] = version;
    mappings[id] = name;
  }
  return {
    ...original,
    name: original.name || `elementspanel-project-${side}`,
    private: true,
    dependencies,
    elementspanel: { ...original.elementspanel, side, plugins: mappings }
  };
}

function installDependencies(directory, language) {
  const t = createTranslator(language);
  const manager = detectPackageManager();
  const args = installArgs(manager);
  const command = managerCommand(manager, args);
  const commandText = formatManagerCommand(manager, args);
  const env =
    manager.name === "yarn" && isModernYarn(manager)
      ? { ...process.env, YARN_ENABLE_IMMUTABLE_INSTALLS: "false" }
      : process.env;
  return new Promise((resolve, reject) => {
    const child = spawn(command.executable, command.args, {
      cwd: directory,
      env,
      stdio: "inherit",
      shell: false
    });
    child.once("error", (cause) =>
      reject(
        lookupError(
          t("TXT_CODE_INIT_INSTALL_FAILED", {
            status: cause.code || cause.message,
            directory,
            command: commandText
          }),
          [t("TXT_CODE_INIT_MANAGER", { manager: managerLabel(manager) })],
          cause
        )
      )
    );
    child.once("exit", (code, signal) =>
      code === 0
        ? resolve()
        : reject(
            lookupError(
              t("TXT_CODE_INIT_INSTALL_FAILED", {
                status: signal || code,
                directory,
                command: commandText
              }),
              [t("TXT_CODE_INIT_MANAGER", { manager: managerLabel(manager) })]
            )
          )
    );
  });
}

async function initialize({
  directory,
  language,
  mode = "full",
  panelPort,
  daemonPort,
  install = true,
  versions,
  builtinPlugins,
  installer = installDependencies
}) {
  const selectedLanguage = language === undefined ? undefined : normalizeLanguage(language);
  if (language !== undefined && !selectedLanguage)
    throw new Error(createTranslator()("TXT_CODE_INIT_LANGUAGE_INVALID"));
  if (!modes.includes(mode))
    throw new Error(createTranslator(selectedLanguage)("TXT_CODE_INIT_MODE_UNKNOWN", { mode }));
  const serviceLanguage =
    selectedLanguage === undefined ? undefined : selectedLanguage === "zh" ? "zh_cn" : "en_us";
  const ports = validatePorts(mode, panelPort, daemonPort, selectedLanguage);
  const destination = await validateDestination(directory, selectedLanguage);
  if (builtinPlugins === undefined || versions === undefined) {
    ({ versions, builtinPlugins } = await resolveBuiltinPlugins(mode, versions, selectedLanguage));
  }
  const manifest = projectManifest(destination, mode, versions, selectedLanguage);
  await fs.mkdir(destination, { recursive: true });
  await fs.writeFile(
    path.join(destination, "package.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
    { flag: "wx" }
  );
  await fs.writeFile(
    path.join(destination, ".gitignore"),
    "node_modules/\npanel/*\n!panel/package.json\n!panel/package-lock.json\ndaemon/*\n!daemon/package.json\n!daemon/package-lock.json\nexternal/*/panel/backend/\nexternal/*/panel/frontend/\nexternal/*/daemon/backend/\nexternal/*/daemon/frontend/\n*.log\n",
    { flag: "wx" }
  );
  await fs.writeFile(path.join(destination, "README.md"), "# ElementsPanel\n", { flag: "wx" });
  // Keep workspace discovery and module resolution compatible with the invoking manager.
  const manager = detectPackageManager();
  if (manager.name === "pnpm")
    await fs.writeFile(
      path.join(destination, "pnpm-workspace.yaml"),
      "packages:\n  - external/*\n",
      {
        flag: "wx"
      }
    );
  if (manager.name === "yarn" && isModernYarn(manager)) {
    await fs.writeFile(path.join(destination, ".yarnrc.yml"), "nodeLinker: node-modules\n", {
      flag: "wx"
    });
    // Declare an independent project so Yarn ignores any parent workspace.
    await fs.writeFile(path.join(destination, "yarn.lock"), "", { flag: "a" });
  }
  for (const side of ["panel", "daemon"]) {
    if (mode !== "full" && mode !== side) continue;
    await fs.mkdir(path.join(destination, side), { recursive: true });
    await fs.writeFile(
      path.join(destination, side, "package.json"),
      `${JSON.stringify(serviceManifest(side, builtinPlugins[side]), null, 2)}\n`,
      { flag: "wx" }
    );
    const configFile = path.join(
      destination,
      side,
      side === "panel" ? "data/SystemConfig/config.json" : "data/Config/global.json"
    );
    await fs.mkdir(path.dirname(configFile), { recursive: true });
    // A prewritten panel config bypasses the runtime's first-run locale detection.
    const config =
      side === "panel"
        ? { httpPort: ports.panel, language: serviceLanguage || detectSystemLanguage() }
        : { port: ports.daemon, ...(serviceLanguage ? { language: serviceLanguage } : {}) };
    await fs.writeFile(configFile, `${JSON.stringify(config, null, 2)}\n`, {
      flag: "wx",
      mode: 0o600
    });
  }
  if (install) await installer(destination, selectedLanguage);
  return { directory: destination, manifest };
}

async function updateBuiltinPlugins({
  directory,
  mode,
  language,
  install = true,
  installer = installDependencies
}) {
  if (mode !== undefined && !modes.includes(mode))
    throw new Error(createTranslator(language)("TXT_CODE_INIT_MODE_UNKNOWN", { mode }));
  const destination = path.resolve(directory);
  const manifest = JSON.parse(await fs.readFile(path.join(destination, "package.json"), "utf8"));
  const sides = ["panel", "daemon"].filter(
    (side) =>
      (!mode || mode === "full" || mode === side) &&
      manifest.dependencies?.[`@elementspanel/${side}`]
  );
  if (!sides.length) throw new Error(createTranslator(language)("TXT_CODE_INIT_RUNTIME_NOT_FOUND"));
  const originals = Object.fromEntries(
    await Promise.all(
      sides.map(async (side) => [
        side,
        JSON.parse(await fs.readFile(path.join(destination, side, "package.json"), "utf8"))
      ])
    )
  );
  const versions = Object.fromEntries(
    sides.map((side) => [side, manifest.dependencies[`@elementspanel/${side}`]])
  );
  const resolved = await resolveBuiltinPlugins(
    sides.length === 2 ? "full" : sides[0],
    versions,
    language
  );
  for (const side of sides) {
    await fs.writeFile(
      path.join(destination, side, "package.json"),
      `${JSON.stringify(
        serviceManifest(side, resolved.builtinPlugins[side], originals[side]),
        null,
        2
      )}\n`
    );
  }
  if (install) await installer(destination, language);
  return { directory: destination, manifest, updated: true };
}

function quoteDirectory(directory) {
  if (process.platform === "win32") return `"${directory}"`;
  return /^[a-zA-Z0-9_./:-]+$/.test(directory)
    ? directory
    : `'${directory.replace(/'/g, "'\\''")}'`;
}

function printNextSteps(result, installed, language) {
  const t = createTranslator(language);
  console.log(
    `\n${t(result.updated ? "TXT_CODE_INIT_UPDATED" : "TXT_CODE_INIT_CREATED", {
      directory: result.directory
    })}`
  );
  console.log(`\n${t("TXT_CODE_INIT_NEXT_STEPS")}`);
  if (result.directory !== path.resolve(process.cwd()))
    console.log(`  cd ${quoteDirectory(result.directory)}`);
  const manager = detectPackageManager().name;
  if (!installed) console.log(`  ${manager} install`);
  console.log(`  ${manager} start`);
}

function createInteractivePrompt() {
  return {
    select: (config) => selectMenu(config),
    text: (config) => textPrompt(config),
    close() {}
  };
}

async function run(argv = process.argv.slice(2)) {
  let prompt;
  try {
    const options = parseArgs(argv);
    const t = createTranslator(options.language);
    if (options.help) {
      console.log(
        t("TXT_CODE_INIT_HELP", { panelPort: defaultPorts.panel, daemonPort: defaultPorts.daemon })
      );
      return;
    }
    if (typeof registerHooks !== "function") throw new Error(t("TXT_CODE_INIT_NODE_VERSION"));
    const interactive = process.stdin.isTTY && process.stdout.isTTY && !options.yes;
    if (interactive && !options.updatePlugins) {
      prompt = createInteractivePrompt();
      await promptOptions(options, prompt);
      prompt = undefined;
    }
    const result = options.updatePlugins
      ? await updateBuiltinPlugins({
          ...options,
          directory: options.directory || "."
        })
      : await initialize({
          ...options,
          directory: options.directory || "my-panel",
          mode: options.mode || "full"
        });
    printNextSteps(result, options.install !== false, options.language);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  } finally {
    prompt?.close();
  }
}

module.exports = {
  parseArgs,
  promptOptions,
  detectSystemLanguage,
  createInteractivePrompt,
  projectManifest,
  developmentScripts,
  initialize,
  updateBuiltinPlugins,
  run
};
