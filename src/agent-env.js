#!/usr/bin/env node
// Starts an agent with JSON settings merged into its environment variables:
//   node agent-env.js '{"NAME":{"key":"value"}}' <program> [args...]
// The Herdr app's hc has no option for a variable and does not pass the caller's on, so there
// foreman starts an agent that takes its model from a variable (opencode 2.x) through this file.
// It merges into the variables of its own terminal: what the user has set there stays, and is
// never on a command line.
import { spawn } from 'node:child_process';
import { realpathSync } from 'node:fs';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { which, launchArgs } from './run.js';

export const WRAPPER = fileURLToPath(import.meta.url);

export const wrapperArgv = (patches, argv) => [process.execPath, WRAPPER, JSON.stringify(patches), ...argv];

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// patches: { NAME: { key: value } }. Returns the new values of those variables; one whose value in
// env is not a JSON object cannot take the patch, is left out and named in unreadable.
export function mergeJsonEnv(patches, env = {}) {
  const out = { env: {}, unreadable: [] };
  for (const [name, patch] of Object.entries(patches)) {
    let had = {};
    try {
      if (env[name]?.trim()) had = JSON.parse(env[name]);
    } catch {
      had = null;
    }
    if (isObject(had)) out.env[name] = JSON.stringify({ ...had, ...patch });
    else out.unreadable.push(name);
  }
  return out;
}

function main([patches, program, ...args]) {
  const merged = mergeJsonEnv(JSON.parse(patches), process.env);
  for (const name of merged.unreadable) console.error(`foreman: ${name} is not plain JSON, so it was left as it is and the chosen model is not set`);
  const env = { ...process.env, ...merged.env };
  const file = which(program, { env });
  if (!file) {
    console.error(`foreman: program not found: ${program}`);
    process.exitCode = 127;
    return;
  }
  const [cmd, argv, options] = launchArgs(file, args);
  const child = spawn(cmd, argv, { ...options, env, stdio: 'inherit' });
  // A key such as ctrl+c reaches the agent from the terminal itself, so it is not sent twice; the
  // handler only keeps this process alive until the agent ends. On Windows a console event reaches
  // both as well, and kill() would end the agent at once instead of telling it.
  const windows = process.platform === 'win32';
  const handlers = ['SIGINT', 'SIGTERM', 'SIGHUP', windows ? 'SIGBREAK' : 'SIGQUIT'].map((signal) => {
    const fromTerminal = windows || (process.stdin.isTTY && ['SIGINT', 'SIGQUIT'].includes(signal));
    const handler = () => { if (!fromTerminal) child.kill(signal); };
    process.on(signal, handler);
    return [signal, handler];
  });
  const release = () => { for (const [signal, handler] of handlers) process.off(signal, handler); };
  child.on('error', (err) => {
    release();
    console.error(`foreman: ${program} could not start: ${err.message}`);
    process.exitCode = 126;
  });
  child.on('exit', (code, signal) => {
    release();
    if (!signal) process.exitCode = code;
    else if (windows) process.exitCode = 128 + (os.constants.signals[signal] ?? 0);
    else process.kill(process.pid, signal);
  });
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(WRAPPER)) {
  try {
    main(process.argv.slice(2));
  } catch (err) {
    console.error(`foreman: ${err.message}`);
    process.exitCode = 1;
  }
}
