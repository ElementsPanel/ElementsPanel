const { randomUUID } = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const https = require("node:https");
const path = require("node:path");
const { pipeline } = require("node:stream/promises");

const GITHUB_RELEASE_MIRROR = "https://gh-proxy.com/";
const DOWNLOAD_TIMEOUT_MS = 60_000;

const sources = [
  [
    "file_zip",
    "linux",
    "arm64",
    "file_zip_linux_arm64",
    "https://github.com/MCSManager/Zip-Tools/releases/latest/download/file_zip_linux_arm64"
  ],
  [
    "file_zip",
    "linux",
    "x64",
    "file_zip_linux_x64",
    "https://github.com/MCSManager/Zip-Tools/releases/latest/download/file_zip_linux_x64"
  ],
  [
    "file_zip",
    "win32",
    "x64",
    "file_zip_win32_x64.exe",
    "https://github.com/MCSManager/Zip-Tools/releases/latest/download/file_zip_win32_x64.exe"
  ],
  [
    "file_zip",
    "darwin",
    "arm64",
    "file_zip_darwin_arm64",
    "https://github.com/MCSManager/Zip-Tools/releases/latest/download/file_zip_darwin_arm64"
  ],
  [
    "file_zip",
    "darwin",
    "x64",
    "file_zip_darwin_amd64",
    "https://github.com/MCSManager/Zip-Tools/releases/latest/download/file_zip_darwin_amd64"
  ],
  [
    "7z",
    "linux",
    "arm64",
    "7z_linux_arm64",
    "https://github.com/MCSManager/Zip-Tools/releases/latest/download/7z_linux_arm64"
  ],
  [
    "7z",
    "linux",
    "x64",
    "7z_linux_x64",
    "https://github.com/MCSManager/Zip-Tools/releases/latest/download/7z_linux_x64"
  ],
  [
    "7z",
    "win32",
    "arm64",
    "7z_win32_arm64.exe",
    "https://github.com/MCSManager/Zip-Tools/releases/latest/download/7z_win32_arm64.exe"
  ],
  [
    "7z",
    "win32",
    "x64",
    "7z_win32_x64.exe",
    "https://github.com/MCSManager/Zip-Tools/releases/latest/download/7z_win32_x64.exe"
  ],
  [
    "7z",
    "darwin",
    "arm64",
    "7z_darwin_arm64",
    "https://github.com/MCSManager/Zip-Tools/releases/latest/download/7z_darwin_arm64"
  ],
  [
    "7z",
    "darwin",
    "x64",
    "7z_darwin_x64",
    "https://github.com/MCSManager/Zip-Tools/releases/latest/download/7z_darwin_x64"
  ],
  [
    "pty",
    "linux",
    "arm64",
    "pty_linux_arm64",
    "https://github.com/MCSManager/PTY/releases/download/latest/pty_linux_arm64"
  ],
  [
    "pty",
    "linux",
    "loong64",
    "pty_linux_loong64",
    "https://github.com/MCSManager/PTY/releases/download/latest/pty_linux_loong64"
  ],
  [
    "pty",
    "linux",
    "x64",
    "pty_linux_x64",
    "https://github.com/MCSManager/PTY/releases/download/latest/pty_linux_x64"
  ],
  [
    "pty",
    "win32",
    "x64",
    "pty_win32_x64.exe",
    "https://github.com/MCSManager/PTY/releases/download/latest/pty_win32_x64.exe"
  ],
  [
    "pty",
    "darwin",
    "arm64",
    "pty_darwin_arm64",
    "https://github.com/MCSManager/PTY/releases/download/latest/pty_darwin_arm64"
  ],
  [
    "pty",
    "darwin",
    "x64",
    "pty_darwin_x64",
    "https://github.com/MCSManager/PTY/releases/download/latest/pty_darwin_x64"
  ]
].map(([name, platform, arch, filename, url]) => ({ name, platform, arch, filename, url }));

const requiredTools = ["file_zip", "pty", "7z"];

function toolSpec(name, platform = process.platform, arch = process.arch) {
  return sources.find(
    (item) => item.name === name && item.platform === platform && item.arch === arch
  );
}

function toolPath(directory, name, platform = process.platform, arch = process.arch) {
  const spec = toolSpec(name, platform, arch);
  return spec ? path.join(directory, "lib", spec.filename) : undefined;
}

async function downloadFile(url, target, redirects = 0) {
  if (redirects > 5) throw new Error(`Too many redirects while downloading ${url}.`);
  const client = url.startsWith("https:") ? https : http;
  const signal = AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS);
  let temporary;
  try {
    const response = await new Promise((resolve, reject) => {
      client
        .get(url, { headers: { "User-Agent": "ElementsPanel daemon" }, signal }, resolve)
        .once("error", reject);
    });
    const { statusCode, headers } = response;
    if (statusCode >= 300 && statusCode < 400 && headers.location) {
      response.destroy();
      const redirect = new URL(headers.location, url);
      if (client === https && redirect.protocol !== "https:")
        throw new Error(`Insecure redirect while downloading ${url}.`);
      return downloadFile(redirect.href, target, redirects + 1);
    }
    if (statusCode !== 200) {
      response.destroy();
      throw new Error(`Download failed (${statusCode}) for ${url}.`);
    }
    if (/^text\/html\b/i.test(headers["content-type"] || "")) {
      response.destroy();
      throw new Error(`Received HTML while downloading a daemon binary from ${url}.`);
    }

    temporary = `${target}.download-${randomUUID()}`;
    await pipeline(response, fs.createWriteStream(temporary, { flags: "wx" }));
    if (!usable(temporary))
      throw new Error(`Downloaded daemon binary is empty: ${path.basename(target)}.`);
    await fs.promises.chmod(temporary, process.platform === "win32" ? 0o666 : 0o755);
    await fs.promises.rename(temporary, target);
  } catch (error) {
    if (temporary) await fs.promises.rm(temporary, { force: true });
    if (signal.aborted) throw new Error(`Download timed out for ${url}.`, { cause: error });
    throw error;
  }
}

function usable(filename) {
  try {
    const stat = fs.statSync(filename);
    return stat.isFile() && stat.size > 0;
  } catch {
    return false;
  }
}

async function ensureRuntimeTools(directory, options = {}) {
  const targetDirectory = path.join(directory, "lib");
  fs.mkdirSync(targetDirectory, { recursive: true });
  const download = options.download || downloadFile;
  for (const name of requiredTools) {
    const spec = toolSpec(name, options.platform || process.platform, options.arch || process.arch);
    if (!spec) {
      throw new Error(
        `No daemon binary download is available for ${name} on ${
          options.platform || process.platform
        }/${options.arch || process.arch}.`
      );
    }
    const target = path.join(targetDirectory, spec.filename);
    if (usable(target)) continue;
    const downloadTool = async (url) => {
      await download(url, target);
      if (!usable(target)) throw new Error(`Downloaded daemon binary is empty: ${spec.filename}.`);
    };
    options.onDownload?.(spec);
    try {
      await downloadTool(spec.url);
    } catch (error) {
      const mirrorUrl = `${GITHUB_RELEASE_MIRROR}${spec.url}`;
      options.onRetry?.(spec, mirrorUrl, error);
      await downloadTool(mirrorUrl);
    }
  }
  return targetDirectory;
}

module.exports = { requiredTools, sources, toolSpec, toolPath, downloadFile, ensureRuntimeTools };
