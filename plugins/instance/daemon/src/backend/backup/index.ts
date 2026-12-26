import archiver from "archiver";
import { once } from "node:events";
import { Transform } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";
import { spawn } from "child_process";
import fs from "fs-extra";
import os from "os";
import path from "path";
import { pipeline } from "stream/promises";
import { v4 } from "uuid";
import type { DaemonPluginContext } from "../../../../../../core/daemon/src/plugin";
type InstanceEntity = any;

// ZIP finalization emits many tiny writes synchronously. Buffer blocks instead of individual fields.
function zipOutput(directoryBytes: number) {
  const blockSize = 64 * 1024;
  let block = Buffer.allocUnsafe(blockSize);
  let used = 0;
  return new Transform({
    readableHighWaterMark: Math.max(blockSize, directoryBytes),
    transform(chunk: Buffer, _encoding, done) {
      if (used && used + chunk.length > blockSize) {
        this.push(block.subarray(0, used));
        block = Buffer.allocUnsafe(blockSize);
        used = 0;
      }
      if (chunk.length >= blockSize) return done(null, chunk);
      used += chunk.copy(block, used);
      done();
    },
    flush(done) {
      if (used) this.push(block.subarray(0, used));
      done();
    }
  });
}

export function apply(ctx: DaemonPluginContext, service = ctx.instances) {
  const BACKUP_FORMATS = ["zip", "tar.gz", "7z"];

  ctx.inject(["settingsForm"], (scope) =>
    scope.settingsForm.declare({
      defaults: () => ({ ...ctx.settings.defaults() }),
      page: () => ({ id: "backups", title: ctx.i18n.$t("TXT_CODE_SETTINGS_PAGE_BACKUPS") }),
      fields: () => [
        {
          key: "instanceBackupPath",
          type: "string",
          title: ctx.i18n.$t("TXT_CODE_DBACKUP_PATH"),
          description: ctx.i18n.$t("TXT_CODE_DBACKUP_PATH_TIP")
        },
        {
          key: "instanceBackupFormat",
          type: "select",
          title: ctx.i18n.$t("TXT_CODE_DBACKUP_FORMAT"),
          options: BACKUP_FORMATS.map((format) => ({ value: format, label: format }))
        },
        {
          key: "instanceBackupCompressionLevel",
          type: "number",
          title: ctx.i18n.$t("TXT_CODE_DBACKUP_LEVEL"),
          description: ctx.i18n.$t("TXT_CODE_DBACKUP_LEVEL_TIP"),
          min: 0,
          max: 9
        },
        {
          key: "instanceBackupMaxSize",
          type: "number",
          title: ctx.i18n.$t("TXT_CODE_DBACKUP_MAX_SIZE"),
          description: ctx.i18n.$t("TXT_CODE_DBACKUP_MAX_SIZE_TIP"),
          unit: "GB",
          min: 0
        }
      ],
      read: () => ({
        instanceBackupPath: ctx.settings.config.instanceBackupPath,
        instanceBackupFormat: ctx.settings.config.instanceBackupFormat,
        instanceBackupCompressionLevel: ctx.settings.config.instanceBackupCompressionLevel,
        instanceBackupMaxSize: ctx.settings.config.instanceBackupMaxSize
      }),
      write: (values) => {
        const config = ctx.settings.config;
        if (values.instanceBackupPath != null) {
          config.instanceBackupPath = String(values.instanceBackupPath);
        }
        const format = values.instanceBackupFormat;
        if (typeof format === "string" && BACKUP_FORMATS.includes(format)) {
          config.instanceBackupFormat = format;
        }
        const level = Number(values.instanceBackupCompressionLevel);
        if (Number.isInteger(level) && level >= 0 && level <= 9) {
          config.instanceBackupCompressionLevel = level;
        }
        const maxSize = Number(values.instanceBackupMaxSize);
        if (Number.isFinite(maxSize) && maxSize >= 0) {
          config.instanceBackupMaxSize = maxSize;
        }
        ctx.settings.save();
      }
    })
  );

  const { AsyncTask, Center: TaskCenter } = ctx.tasks;
  const {
    GitignoreMatcher,
    decompressWithProgress,
    check7zipStatus,
    sevenZipPath,
    zipTimeoutSeconds
  } = ctx.archive;
  const Instance = service.Instance;
  const t = ctx.i18n.$t;
  const protocol = ctx.protocol;
  const instances = service.subsystem;
  const logger = ctx.logger;
  type InstanceBackupMatcher = InstanceType<typeof GitignoreMatcher>;

  const BACKUP_EXTENSIONS = [".zip", ".tar.gz", ".7z"];
  const GB_IN_BYTES = 1024 * 1024 * 1024;

  const getBackupDirPath = (instanceUuid: string) =>
    path.join(
      path.normalize(
        ctx.settings.config.instanceBackupPath || path.join(process.cwd(), "data/backups")
      ),
      instanceUuid
    );

  // Archive timestamps are in milliseconds; results are newest first.
  const listBackupFiles = async (instanceUuid: string) => {
    const instanceBackupDir = getBackupDirPath(instanceUuid);
    if (!(await fs.pathExists(instanceBackupDir))) return [];
    const backups: Array<{ name: string; size: number; time: number }> = [];
    for (const file of await fs.readdir(instanceBackupDir)) {
      const lowerFileName = file.toLowerCase();
      if (!BACKUP_EXTENSIONS.some((extension) => lowerFileName.endsWith(extension))) continue;
      const stat = await fs.stat(path.join(instanceBackupDir, file)).catch(() => null);
      if (!stat?.isFile()) continue;
      backups.push({ name: file, size: stat.size, time: stat.birthtimeMs || stat.ctimeMs });
    }
    return backups.sort((a, b) => b.time - a.time);
  };

  const toGigabytes = (bytes: number) => (bytes / GB_IN_BYTES).toFixed(2);

  // Keep the running task first. Waiting tasks must not stop their instances.
  const queue = new Map<InstanceBackupTask, () => void>();

  class InstanceBackupTask extends AsyncTask {
    public static readonly TYPE = "InstanceBackupTask";

    private backupPath = "";
    private backupFileName = "";
    private ownsBusyState = false;

    private controller?: AbortController;
    private work?: Promise<void>;

    constructor(
      private readonly instance: InstanceEntity,
      private readonly scheduled = false
    ) {
      super();
      this.taskId = `${InstanceBackupTask.TYPE}-${instance.instanceUuid}-${v4()}`;
      this.type = InstanceBackupTask.TYPE;
    }

    async onStart() {
      this.ownsBusyState = false;
      this.controller = new AbortController();
      const { signal } = this.controller;
      const queued = queue.size > 0;
      await new Promise<void>((resolve) => {
        queue.set(this, resolve);
        if (!queued) resolve();
      });
      if (signal.aborted) return;
      try {
        if (queued && instances.getInstance(this.instance.instanceUuid) !== this.instance)
          throw new Error(t("TXT_CODE_COMMON_THE_TARGET_INSTANCE_DOES_NOT_EXIST"));
        this.work = this.createArchive(signal);
        await this.work;
      } catch (error: any) {
        if (signal.aborted) return;
        this.instance.println(
          "ERROR",
          t("TXT_CODE_INSTANCE_BACKUP_FAILED", { err: error.message })
        );
        await this.error(error);
        return;
      }
      await this.stop();
    }

    private async createArchive(signal: AbortSignal) {
      if (this.instance.status() === Instance.STATUS_BUSY) {
        throw new Error(t("TXT_CODE_INSTANCE_CONF_INSTANCE_BUSY"));
      }
      await checkBackupBudget(this.instance, this.scheduled, signal);
      signal.throwIfAborted();

      this.instance.println("INFO", t("TXT_CODE_INSTANCE_BACKUP_START"));

      const configuredPath = ctx.settings.config.instanceBackupPath;
      this.backupPath = path.normalize(configuredPath || path.join(process.cwd(), "data/backups"));
      await fs.ensureDir(this.backupPath);
      signal.throwIfAborted();

      if (this.instance.status() !== Instance.STATUS_STOP) {
        this.instance.println("INFO", t("TXT_CODE_INSTANCE_BACKUP_STOPPING"));
        await this.instance.execPreset("stop");
        let retry = 0;
        while (this.instance.status() !== Instance.STATUS_STOP && retry < 60) {
          await sleep(1000, undefined, { signal });
          retry++;
        }
        if (this.instance.status() !== Instance.STATUS_STOP) {
          throw new Error(t("TXT_CODE_INSTANCE_BACKUP_STOP_TIMEOUT"));
        }
      }

      signal.throwIfAborted();
      this.instance.status(Instance.STATUS_BUSY);
      this.ownsBusyState = true;
      this.instance.println("INFO", t("TXT_CODE_INSTANCE_BACKUP_COMPRESSING"));

      const now = new Date();
      const dateStr =
        now.getFullYear() +
        "-" +
        String(now.getMonth() + 1).padStart(2, "0") +
        "-" +
        String(now.getDate()).padStart(2, "0") +
        "_" +
        String(now.getHours()).padStart(2, "0") +
        "-" +
        String(now.getMinutes()).padStart(2, "0") +
        "-" +
        String(now.getSeconds()).padStart(2, "0");
      const backupId = v4().split("-")[0];
      const configuredFormat = ctx.settings.config.instanceBackupFormat;
      const backupFormat =
        configuredFormat === "tar.gz" || configuredFormat === "7z" ? configuredFormat : "zip";
      const configuredLevel = ctx.settings.config.instanceBackupCompressionLevel;
      const compressionLevel = Number.isInteger(configuredLevel)
        ? Math.min(9, Math.max(0, configuredLevel))
        : 9;
      this.backupFileName = `${backupId}-${dateStr}.${backupFormat}`;

      const instanceBackupDir = path.join(this.backupPath, this.instance.instanceUuid);
      await fs.ensureDir(instanceBackupDir);
      const targetArchivePath = path.join(instanceBackupDir, this.backupFileName);
      const instanceCwd = this.instance.absoluteCwdPath();

      const epbaklstPath = path.join(instanceCwd, ".epbaklst");
      let gitignoreMatcher: InstanceBackupMatcher | null = null;
      let blacklistedCount = 0;

      if (await fs.pathExists(epbaklstPath)) {
        const content = await fs.readFile(epbaklstPath, "utf-8");
        const firstLine = content.split(/\r?\n/)[0]?.trim() || "";
        const whitelistMode = firstLine.toLowerCase() === "$white";
        gitignoreMatcher = new GitignoreMatcher(content, instanceCwd, whitelistMode);
      }

      const whitelistMode = gitignoreMatcher ? gitignoreMatcher.isWhitelistMode() : false;
      const excludedDir = path.resolve(instanceBackupDir);
      async function* walkDir(
        dir: string,
        relativePath = "",
        whitelistedParent = false
      ): AsyncGenerator<string> {
        signal.throwIfAborted();
        for await (const entry of await fs.opendir(dir)) {
          signal.throwIfAborted();
          const fullPath = path.join(dir, entry.name);
          // A backup directory inside the instance must not back up itself.
          if (path.resolve(fullPath) === excludedDir) continue;
          const relPath = path.join(relativePath, entry.name);
          if (entry.isDirectory()) {
            let dirWhitelisted = whitelistedParent;
            if (!dirWhitelisted && gitignoreMatcher) {
              const dirIgnored = gitignoreMatcher.isIgnored(relPath, true);
              if (whitelistMode) {
                dirWhitelisted = !dirIgnored;
              } else if (dirIgnored) {
                blacklistedCount++;
                continue;
              }
            }
            yield* walkDir(fullPath, relPath, dirWhitelisted);
          } else {
            if (
              !whitelistedParent &&
              gitignoreMatcher &&
              gitignoreMatcher.isIgnored(relPath, false)
            ) {
              blacklistedCount++;
              continue;
            }
            yield relPath;
          }
        }
      }

      const reportExclusions = () => {
        if (blacklistedCount > 0) {
          this.instance.println(
            "INFO",
            t("TXT_CODE_INSTANCE_BACKUP_EXCLUDED", { num: String(blacklistedCount) })
          );
        }
      };

      const progressPrefix = `\x1b[K\r`;
      let lastPercent = -1;
      const printProgress = (percent: number) => {
        const normalizedPercent = Math.min(100, Math.max(0, Math.floor(percent)));
        if (normalizedPercent <= lastPercent) return;
        lastPercent = normalizedPercent;
        const barLength = 30;
        const filled = Math.floor((normalizedPercent / 100) * barLength);
        const empty = barLength - filled;
        const bar = "[" + "#".repeat(filled) + " ".repeat(empty) + "]";
        this.instance.print(`${progressPrefix}${bar} ${normalizedPercent}%`);
      };

      if (backupFormat === "7z") {
        if (!(await check7zipStatus()))
          throw new Error(t("TXT_CODE_COMMON_7ZIP_PROGRAM_NOT_FOUND"));
        const absoluteTargetArchivePath = path.resolve(targetArchivePath);
        const listFilePath = path.join(
          os.tmpdir(),
          `elements-panel-instance-backup-${backupId}.lst`
        );
        try {
          const listPaths = async function* () {
            for await (const name of walkDir(instanceCwd)) {
              yield name.replace(/\\/g, "/") + "\n";
            }
          };
          await pipeline(listPaths(), fs.createWriteStream(listFilePath), { signal });
          reportExclusions();
          signal.throwIfAborted();
          const result = await new Promise<{ stdout: string; stderr: string }>(
            (resolve, reject) => {
              const child = spawn(
                sevenZipPath,
                [
                  "a",
                  absoluteTargetArchivePath,
                  "-t7z",
                  `-mx=${compressionLevel}`,
                  "-scsUTF-8",
                  "-spd",
                  "-bsp1",
                  `@${listFilePath}`
                ],
                { cwd: instanceCwd, windowsHide: true }
              );
              let stdout = "";
              let stderr = "";
              let progressOutput = "";
              let settled = false;
              const kill = () => child.kill();
              signal.addEventListener("abort", kill, { once: true });
              let timedOut = false;
              const timeout = setTimeout(() => {
                timedOut = true;
                kill();
              }, zipTimeoutSeconds * 1000);
              const consume = (chunk: Buffer, isStderr: boolean) => {
                const text = chunk.toString();
                if (isStderr) {
                  stderr = (stderr + text).slice(-4096);
                } else {
                  stdout = (stdout + text).slice(-4096);
                  progressOutput = `${progressOutput}${text}`.slice(-128);
                  const matches = progressOutput.match(/(?:^|\D)(\d{1,3})%/g) || [];
                  for (const match of matches) {
                    const percent = Number(match.match(/\d+/)?.[0]);
                    if (Number.isFinite(percent)) printProgress(percent);
                  }
                  const lastPercentIndex = progressOutput.lastIndexOf("%");
                  if (lastPercentIndex >= 0)
                    progressOutput = progressOutput.slice(lastPercentIndex + 1);
                }
              };
              printProgress(0);
              child.stdout.on("data", (chunk: Buffer) => consume(chunk, false));
              child.stderr.on("data", (chunk: Buffer) => consume(chunk, true));
              child.on("error", (error) => {
                clearTimeout(timeout);
                signal.removeEventListener("abort", kill);
                if (!settled) {
                  settled = true;
                  reject(error);
                }
              });
              child.on("close", (code) => {
                clearTimeout(timeout);
                signal.removeEventListener("abort", kill);
                if (settled) return;
                settled = true;
                if (signal.aborted) reject(signal.reason);
                else if (timedOut) reject(new Error(t("TXT_CODE_COMMON_DECOMPRESSION_TIMED_OUT")));
                else if (code === 0) resolve({ stdout, stderr });
                else
                  reject(
                    new Error(`${stdout}\n${stderr}`.trim() || `7-Zip exited with code ${code}`)
                  );
              });
            }
          );
          const output = `${result.stdout}\n${result.stderr}`;
          const archiveStat = await fs.stat(absoluteTargetArchivePath).catch(() => null);
          if (!archiveStat?.isFile() || archiveStat.size === 0) {
            throw new Error(output.trim() || t("TXT_CODE_COMMON_UNKNOWN_ERROR"));
          }
          printProgress(100);
        } catch (error) {
          await fs.remove(absoluteTargetArchivePath).catch(() => undefined);
          throw error;
        } finally {
          await fs.remove(listFilePath).catch(() => undefined);
        }
      } else {
        // Count names without retaining file metadata or opening source streams.
        let count = 0;
        let directoryBytes = 0;
        for await (const name of walkDir(instanceCwd)) {
          count++;
          // Allow for the central header and ZIP64 extra field.
          if (backupFormat === "zip") directoryBytes += 46 + 28 + Buffer.byteLength(name);
        }
        reportExclusions();
        printProgress(0);
        const archive =
          backupFormat === "tar.gz"
            ? archiver("tar", { gzip: true, gzipOptions: { level: compressionLevel } })
            : archiver("zip", { zlib: { level: compressionLevel } });
        const output = fs.createWriteStream(targetArchivePath);
        const stopWriting = new AbortController();
        const writing = AbortSignal.any([signal, stopWriting.signal]);
        const drain =
          backupFormat === "zip"
            ? pipeline(archive, zipOutput(directoryBytes), output, { signal: writing })
            : pipeline(archive, output, { signal: writing });
        const appendFiles = async () => {
          let processed = 0;
          for await (const name of walkDir(instanceCwd)) {
            writing.throwIfAborted();
            const file = path.join(instanceCwd, name);
            const stats = await fs.lstat(file);
            writing.throwIfAborted();
            if (stats.isFile()) {
              const input = fs.createReadStream(file, { signal: writing });
              input.on("error", (error) => archive.destroy(error));
              archive.append(input, { name, stats });
            } else if (stats.isSymbolicLink()) {
              archive.file(file, { name, stats });
            } else {
              continue;
            }
            // Archiver accepts unlimited queued entries. Wait for the current one.
            await once(archive, "entry", { signal: writing });
            printProgress(Math.min(99, (++processed / Math.max(1, count)) * 100));
          }
          await archive.finalize();
        };
        try {
          await Promise.all([drain, appendFiles()]);
          printProgress(100);
        } catch (error) {
          stopWriting.abort();
          archive.abort();
          await drain.catch(() => {});
          await fs.remove(targetArchivePath).catch(() => {});
          throw error;
        }
      }

      this.instance.print("\n");
      this.instance.println(
        "INFO",
        t("TXT_CODE_INSTANCE_BACKUP_SUCCESS", { name: this.backupFileName })
      );
      logger.info(
        `Instance backup success: ${this.instance.config.nickname} -> ${targetArchivePath}`
      );
    }

    async onStop() {
      this.controller?.abort();
      await this.work?.catch(() => {});
      this.work = undefined;
      this.controller = undefined;
      const first = queue.keys().next().value === this;
      const resume = queue.get(this);
      queue.delete(this);
      if (first) queue.values().next().value?.();
      else resume?.();
      if (this.ownsBusyState && this.instance.status() === Instance.STATUS_BUSY) {
        this.instance.status(Instance.STATUS_STOP);
      }
      this.instance.print("\n");
    }

    async onError(error: Error) {
      logger.error(`InstanceBackupTask Error: ${error.message}`);
    }

    toObject() {
      return {
        taskId: this.taskId,
        status: this.status(),
        instanceUuid: this.instance.instanceUuid,
        backupFileName: this.backupFileName,
        backupPath: this.backupPath
      };
    }
  }

  const createBackupTask = (instance: InstanceEntity) => new InstanceBackupTask(instance);
  const getBackupPath = (instanceUuid: string, backupName: unknown) => {
    if (typeof backupName !== "string" || !backupName || path.basename(backupName) !== backupName) {
      throw new Error(t("TXT_CODE_INSTANCE_FILE_ACCESS_DENIED"));
    }
    const backupRoot = path.resolve(
      ctx.settings.config.instanceBackupPath || path.join(process.cwd(), "data/backups")
    );
    const instanceBackupDir = path.resolve(backupRoot, instanceUuid);
    const archivePath = path.resolve(instanceBackupDir, backupName);
    const relativePath = path.relative(instanceBackupDir, archivePath);
    if (
      !relativePath ||
      relativePath === ".." ||
      relativePath.startsWith(".." + path.sep) ||
      path.isAbsolute(relativePath)
    ) {
      throw new Error(t("TXT_CODE_INSTANCE_FILE_ACCESS_DENIED"));
    }
    return archivePath;
  };

  ctx.tasks.register("instance_backup", {
    type: InstanceBackupTask.TYPE,
    create: createBackupTask
  });
  // Reserve room for an average archive. Only scheduled backups can evict old files.
  const checkBackupBudget = async (
    instance: InstanceEntity,
    scheduled: boolean,
    signal: AbortSignal
  ) => {
    const limitGb = Number(ctx.settings.config.instanceBackupMaxSize);
    if (!Number.isFinite(limitGb) || limitGb <= 0) return;
    const instanceBackupDir = getBackupDirPath(instance.instanceUuid);
    const backups = await listBackupFiles(instance.instanceUuid);
    let usedBytes = backups.reduce((total, backup) => total + backup.size, 0);
    while (backups.length) {
      signal.throwIfAborted();
      const averageBytes = usedBytes / backups.length;
      if (limitGb * GB_IN_BYTES - usedBytes >= averageBytes) return;
      if (!scheduled) {
        throw new Error(
          t("TXT_CODE_INSTANCE_BACKUP_QUOTA_EXCEEDED", {
            limit: String(limitGb),
            used: toGigabytes(usedBytes),
            average: toGigabytes(averageBytes)
          })
        );
      }
      const oldest = backups.pop()!;
      await fs.remove(path.join(instanceBackupDir, oldest.name));
      usedBytes -= oldest.size;
      instance.println(
        "INFO",
        t("TXT_CODE_INSTANCE_BACKUP_AUTO_DELETE_OLDEST", { name: oldest.name })
      );
    }
  };

  ctx.schedules.register("backup", async (instance) => {
    const runningBackup = TaskCenter.getTasks(InstanceBackupTask.TYPE).find(
      (task) => task.toObject().instanceUuid === instance.instanceUuid && task.status() === 1
    );
    const backupTask = runningBackup || new InstanceBackupTask(instance, true);
    if (!runningBackup) TaskCenter.addTask(backupTask);
    await backupTask.wait();
  });

  ctx.protocol.on("instance/backup/list", async (routerCtx, data) => {
    try {
      const instanceUuid = data.instanceUuid;
      if (!instances.getInstance(instanceUuid))
        throw new Error(t("TXT_CODE_COMMON_THE_TARGET_INSTANCE_DOES_NOT_EXIST"));
      const backups = await listBackupFiles(instanceUuid);
      protocol.response(
        routerCtx,
        backups.map((backup) => ({ ...backup, time: new Date(backup.time).toLocaleString() }))
      );
    } catch (error: any) {
      protocol.responseError(routerCtx, error);
    }
  });

  ctx.protocol.on("instance/backup/delete", async (routerCtx, data) => {
    try {
      if (!instances.getInstance(data.instanceUuid))
        throw new Error(t("TXT_CODE_COMMON_THE_TARGET_INSTANCE_DOES_NOT_EXIST"));
      const filePath = getBackupPath(data.instanceUuid, data.backupName);
      if (fs.existsSync(filePath)) await fs.remove(filePath);
      protocol.response(routerCtx, true);
    } catch (error: any) {
      protocol.responseError(routerCtx, error);
    }
  });

  ctx.protocol.on("instance/backup/restore", async (routerCtx, data) => {
    try {
      const instance = instances.getInstance(data.instanceUuid);
      if (!instance) throw new Error(t("TXT_CODE_COMMON_THE_TARGET_INSTANCE_DOES_NOT_EXIST"));
      if (instance.status() !== Instance.STATUS_STOP) {
        if (instance.status() === Instance.STATUS_BUSY) {
          throw new Error(t("TXT_CODE_INSTANCE_CONF_INSTANCE_BUSY"));
        }
        if (
          instance.status() === Instance.STATUS_RUNNING ||
          instance.status() === Instance.STATUS_STARTING
        ) {
          instance.println("INFO", t("TXT_CODE_INSTANCE_BACKUP_STOPPING"));
          await instance.execPreset("stop");
        }
        let stopSuccess = false;
        for (let i = 0; i < 60; i++) {
          if (instance.status() === Instance.STATUS_STOP) {
            stopSuccess = true;
            break;
          }
          await new Promise((resolve) => setTimeout(resolve, 1000));
        }
        if (!stopSuccess) throw new Error(t("TXT_CODE_INSTANCE_BACKUP_STOP_TIMEOUT"));
      }
      const archivePath = getBackupPath(data.instanceUuid, data.backupName);
      if (!fs.existsSync(archivePath)) throw new Error(t("TXT_CODE_INSTANCE_FILE_ACCESS_DENIED"));
      instance.status(Instance.STATUS_BUSY);
      instance.println("INFO", t("TXT_CODE_INSTANCE_BACKUP_RESTORING"));
      const tasks = ctx.get("backgroundTasks");
      let current = 0;
      tasks?.progress(() => ({ current, total: 100 }));
      const pending = (async () => {
        try {
          const destDir = instance.absoluteCwdPath();
          const progressPrefix = `\x1b[K\r`;
          let lastPercent = -1;
          await decompressWithProgress(
            archivePath,
            destDir,
            (percent: number) => {
              current = percent;
              if (percent === lastPercent) return;
              lastPercent = percent;
              const barLength = 30;
              const filled = Math.floor((percent / 100) * barLength);
              const bar = "[" + "#".repeat(filled) + " ".repeat(barLength - filled) + "]";
              instance.print(`${progressPrefix}${bar} ${percent}%`);
            },
            instance.config.fileCode
          );
          instance.print("\n");
          instance.println("INFO", t("TXT_CODE_INSTANCE_BACKUP_RESTORE_SUCCESS"));
        } catch (error: any) {
          tasks?.fail(error);
          instance.print("\n");
          logger.error(t("TXT_CODE_INSTANCE_BACKUP_RESTORE_FAILED", { err: error.message }));
          instance.println(
            "ERROR",
            t("TXT_CODE_INSTANCE_BACKUP_RESTORE_FAILED", { err: error.message })
          );
        } finally {
          instance.status(Instance.STATUS_STOP);
        }
      })();
      tasks?.follow(pending);
      protocol.response(routerCtx, true);
    } catch (error: any) {
      protocol.responseError(routerCtx, error);
    }
  });

  ctx.features.add("instanceBackup");
}
