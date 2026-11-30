const { execFile } = require("node:child_process");
const { promisify } = require("node:util");

const execFileAsync = promisify(execFile);

const CLI_PATTERNS = {
  npm: /(?:^|[\\/])npm(?:-cli)?\.(?:c?js|mjs)$/i,
  pnpm: /(?:^|[\\/])pnpm\.(?:c?js|mjs)$/i,
  yarn: /(?:^|[\\/])yarn(?:-\d+\.\d+\.\d+)?\.(?:c?js|mjs|js)$/i
};
const MANAGERS = ["npm", "pnpm", "yarn"];

/** Prefer the CLI that launched this process; fall back to the user agent. */
function detectPackageManager(env = process.env) {
  const execPath = env.npm_execpath || "";
  const agent = /^([^\s/]+)\/(\S+)/.exec(env.npm_config_user_agent || "");
  for (const name of MANAGERS) {
    if (!CLI_PATTERNS[name].test(execPath)) continue;
    const pathVersion = name === "yarn" ? /yarn-(\d+\.\d+\.\d+)/.exec(execPath)?.[1] : undefined;
    return {
      name,
      execPath,
      version: pathVersion || (agent && agent[1] === name ? agent[2] : undefined)
    };
  }
  if (agent && MANAGERS.includes(agent[1])) return { name: agent[1], execPath, version: agent[2] };
  const base = execPath.replace(/\\/g, "/").split("/").pop() || "";
  if (/pnpm/i.test(base)) return { name: "pnpm", execPath };
  if (/yarn/i.test(base)) return { name: "yarn", execPath };
  return { name: "npm", execPath };
}

function isModernYarn(manager) {
  return manager.name === "yarn" && Number(/^(\d+)/.exec(manager.version || "")?.[1] || 0) >= 2;
}

function managerLabel(manager) {
  return manager.version ? `${manager.name} ${manager.version}` : manager.name;
}

/** Run the package manager itself through Node when its CLI path is known. */
function managerCommand(manager, args) {
  if (manager.execPath && CLI_PATTERNS[manager.name]?.test(manager.execPath))
    return { executable: process.execPath, args: [manager.execPath, ...args] };
  if (process.platform === "win32")
    return {
      executable: process.env.ComSpec || "cmd.exe",
      args: [
        "/d",
        "/s",
        "/c",
        `${manager.name} ${args.map((item) => `"${item.replace(/"/g, '""')}"`).join(" ")}`
      ]
    };
  return { executable: manager.name, args };
}

function formatManagerCommand(manager, args) {
  return `${manager.name} ${args.join(" ")}`;
}

function viewArgs(manager, spec) {
  if (manager.name === "pnpm") return ["view", spec, "--json"];
  if (manager.name === "yarn")
    return isModernYarn(manager) ? ["npm", "info", spec, "--json"] : ["info", spec, "--json"];
  return ["view", spec, "--json", "--prefer-online"];
}

/** Install command for a project root or a standalone service directory. */
function installArgs(manager, { standalone = false, ignoreScripts = false } = {}) {
  if (manager.name === "pnpm")
    return [
      "install",
      ...(standalone ? ["--ignore-workspace"] : []),
      ...(ignoreScripts ? ["--ignore-scripts"] : [])
    ];
  if (manager.name === "yarn")
    return ["install", ...(ignoreScripts && !isModernYarn(manager) ? ["--ignore-scripts"] : [])];
  return [
    "install",
    "--no-fund",
    "--no-audit",
    ...(standalone ? ["--workspaces=false"] : []),
    ...(ignoreScripts ? ["--ignore-scripts"] : [])
  ];
}

function runScriptArgs(script) {
  return ["run", script];
}

function publishArgs(manager, access = "public") {
  if (manager.name === "pnpm") return ["publish", "--access", access, "--no-git-checks"];
  if (manager.name === "yarn")
    return isModernYarn(manager)
      ? ["npm", "publish", "--access", access]
      : ["publish", "--access", access];
  return ["publish", "--access", access];
}

function runManager(manager, args, options) {
  const command = managerCommand(manager, args);
  return execFileAsync(command.executable, command.args, options);
}

module.exports = {
  detectPackageManager,
  isModernYarn,
  managerLabel,
  managerCommand,
  formatManagerCommand,
  viewArgs,
  installArgs,
  runScriptArgs,
  publishArgs,
  runManager
};
