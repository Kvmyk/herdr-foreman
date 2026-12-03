// Real implementations of everything main() needs; tests pass their own.
import { randomUUID } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, renameSync, rmdirSync, readdirSync, readFileSync, statSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { run, which } from './run.js';
import { paths } from './config.js';

const BIN = fileURLToPath(new URL('../bin/foreman.js', import.meta.url));

// How the leader runs foreman. A Windows path gets forward slashes: node takes
// them, and they survive bash, cmd, PowerShell and an agent re-quoting them.
export function foremanCommand(found, bin = BIN) {
  return found ? 'foreman' : `node "${bin.replace(/\\/g, '/')}"`;
}

function writeFile(file, data) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, data);
}

function appendFile(file, data) {
  mkdirSync(path.dirname(file), { recursive: true });
  appendFileSync(file, data);
}

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

export function realDeps() {
  return {
    run,
    which: (name, options) => which(name, options),
    env: process.env,
    cwd: process.cwd(),
    homedir: os.homedir(),
    platform: process.platform,
    tmpdir: os.tmpdir(),
    nodeVersion: process.versions.node,
    paths: paths(),
    readFile: (file) => readFileSync(file, 'utf8'),
    readJson,
    writeFile,
    writeRunFile(file, data) {
      const temp = file + '.' + randomUUID() + '.tmp';
      try {
        writeFileSync(temp, data);
        renameSync(temp, file);
      } finally {
        rmSync(temp, { force: true });
      }
    },
    withRunLock(file, fn) {
      const lock = file + '.lock';
      const owner = path.join(lock, String(process.pid));
      const until = Date.now() + 2000;
      const pause = new Int32Array(new SharedArrayBuffer(4));
      while (true) {
        try {
          mkdirSync(lock);
          writeFileSync(owner, '');
          break;
        } catch (err) {
          if (err.code !== 'EEXIST') throw err;
          // If the process died mid-write, the previous complete record is still readable.
          try {
            const owners = readdirSync(lock);
            if (owners.length === 1 && /^\d+$/.test(owners[0])) {
              try {
                process.kill(Number(owners[0]), 0);
              } catch (probe) {
                if (probe.code === 'ESRCH') {
                  rmSync(path.join(lock, owners[0]), { force: true });
                  rmdirSync(lock);
                }
              }
            } else if (!owners.length && Date.now() - statSync(lock).mtimeMs > 30000) {
              rmdirSync(lock);
            }
          } catch (probe) {
            if (!['ENOENT', 'ENOTEMPTY'].includes(probe.code)) throw probe;
          }
          if (Date.now() >= until) throw new Error('run state is locked: ' + lock);
          Atomics.wait(pause, 0, 0, 20);
        }
      }
      try {
        return fn();
      } finally {
        rmSync(owner, { force: true });
        rmdirSync(lock);
      }
    },
    appendFile,
    mkdir: (dir, opts) => mkdirSync(dir, opts),
    exists: existsSync,
    mtimeMs: (file) => { try { return statSync(file).mtimeMs; } catch { return null; } },
    readdir: (dir) => readdirSync(dir),
    removeFile: (file) => rmSync(file, { force: true }),
    removeDir: (dir) => rmSync(dir, { recursive: true, force: true, maxRetries: 30, retryDelay: 500 }),
    fetchImpl: fetch,
    now: Date.now,
    stdout: process.stdout,
    stderr: process.stderr,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    spawnDetached(cmd, args) {
      const child = spawn(which(cmd) ?? cmd, args, { detached: true, stdio: 'ignore', windowsHide: true });
      child.unref();
    },
    attach() {
      spawnSync(which('herdr') ?? 'herdr', [], { stdio: 'inherit' });
    },
    // The task piped in on standard input; null when stdin is a terminal.
    async readStdin() {
      if (process.stdin.isTTY !== false) return null;
      let text = '';
      for await (const chunk of process.stdin) text += chunk;
      return text;
    },
    foremanCmd: foremanCommand(Boolean(which('foreman'))),
  };
}
