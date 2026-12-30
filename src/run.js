// Running external programs (herdr, git, agent CLIs) the same way on Windows,
// macOS and Linux. npm installs CLIs on Windows as .cmd shims, which Node can
// only start through cmd.exe, so those get a shell with strictly checked args.
import { spawn } from 'node:child_process';
import { accessSync, constants, readdirSync, statSync } from 'node:fs';
import path from 'node:path';

const SHELL_UNSAFE = /["%!^&|<>\r\n]/;

function executable(file) {
  try {
    if (!statSync(file, { throwIfNoEntry: false })?.isFile()) return false;
    if (process.platform !== 'win32') accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function which(name, { env = process.env, platform = process.platform, exists = executable, listings } = {}) {
  const p = platform === 'win32' ? path.win32 : path.posix;
  const normalize = (entry) => platform === 'win32' ? entry.toLowerCase() : entry;
  const exts = platform === 'win32'
    ? (env.PATHEXT || env.Pathext || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean)
    : [''];
  const hasExt = platform === 'win32' && exts.some((e) => name.toLowerCase().endsWith(e.toLowerCase()));
  const candidates = (base) => (platform !== 'win32' || hasExt ? [base] : exts.map((e) => base + e));

  if (name.includes('/') || name.includes('\\')) {
    return candidates(name).find((c) => exists(c)) ?? null;
  }
  const dirs = (env.PATH || env.Path || '').split(platform === 'win32' ? ';' : ':').filter(Boolean);
  for (const dir of dirs) {
    if (listings && !listings.has(dir)) {
      try {
        listings.set(dir, new Set(readdirSync(dir).map(normalize)));
      } catch {
        // Traversing a directory can be allowed even when listing it is not.
        listings.set(dir, null);
      }
    }
    const names = listings?.get(dir);
    for (const c of candidates(p.join(dir, name))) {
      if ((!names || names.has(normalize(p.basename(c)))) && exists(c)) return c;
    }
  }
  return null;
}

// What spawn() takes to start the program file that which() found: [file, args, options].
// Throws UNSAFE_ARG for an argument that cmd.exe would not pass on as it is.
export function launchArgs(resolved, args) {
  if (process.platform !== 'win32' || !/\.(cmd|bat)$/i.test(resolved)) return [resolved, args, {}];
  const bad = args.find((a) => SHELL_UNSAFE.test(String(a)));
  if (bad !== undefined) {
    const err = new Error(`argument not allowed for ${path.basename(resolved)}: ${bad}`);
    err.code = 'UNSAFE_ARG';
    throw err;
  }
  const quote = (a) => (a === '' || /\s/.test(a) ? `"${a}"` : a);
  return [[`"${resolved}"`, ...args.map((a) => quote(String(a)))].join(' '), [], { shell: true }];
}

// input: written to the program's standard input, which is then closed; with
// inputOpenUntil(stdoutSoFar), closed only once that says true (a program
// such as `hc connect` stops at the end of its input, answered or not).
export function run(cmd, args = [], { cwd, env, timeoutMs = 30000, input, inputOpenUntil = null, signal } = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      resolve({ code: null, stdout: '', stderr: '', timedOut: true });
      return;
    }
    const resolved = which(cmd, { env: env ?? process.env });
    if (!resolved) {
      const err = new Error(`program not found: ${cmd}`);
      err.code = 'ENOENT';
      reject(err);
      return;
    }

    const windows = process.platform === 'win32';
    let child;
    const stdio = [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'];
    try {
      const [file, argv, options] = launchArgs(resolved, args);
      child = spawn(file, argv, { cwd, env, detached: !windows, windowsHide: true, stdio, ...options });
    } catch (err) {
      reject(err);
      return;
    }

    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let inputOpen = input !== undefined && Boolean(inputOpenUntil);
    child.stdout.setEncoding('utf8').on('data', (d) => {
      stdout += d;
      if (inputOpen && inputOpenUntil(stdout)) {
        inputOpen = false;
        child.stdin.end();
      }
    });
    child.stderr.setEncoding('utf8').on('data', (d) => { stderr += d; });

    let termination;
    const terminate = () => {
      if (timedOut) return;
      timedOut = true;
      if (!child.pid) return;
      if (windows) {
        // Kill the whole tree: a shim leaves the real program as a grandchild.
        termination = new Promise((done) => {
          const killer = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
          killer.once('error', () => done(false));
          killer.once('close', (code) => done(code === 0));
        }).then((killed) => {
          if (killed) return;
          child.kill('SIGKILL');
          child.stdout.destroy();
          child.stderr.destroy();
        });
      } else {
        try {
          process.kill(-child.pid, 'SIGKILL');
        } catch (err) {
          if (err.code !== 'ESRCH') child.kill('SIGKILL');
          child.stdout.destroy();
          child.stderr.destroy();
        }
      }
    };
    const timer = setTimeout(terminate, timeoutMs);
    signal?.addEventListener('abort', terminate, { once: true });
    const clear = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', terminate);
    };

    child.on('error', (err) => {
      clear();
      reject(err);
    });
    child.on('close', async (code) => {
      clear();
      await termination;
      resolve({ code: timedOut ? null : code, stdout, stderr, timedOut });
    });

    if (input !== undefined) {
      // A program that ends before reading all of it is no error here.
      child.stdin.on('error', () => {});
      if (inputOpen) child.stdin.write(input);
      else child.stdin.end(input);
    }
  });
}
