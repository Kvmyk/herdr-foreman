// foreman: describe a task, a lead agent splits it across your coding agents.
// Installed and updated by "foreman setup"; edit a copy under another name,
// a changed file is left alone. Ctrl+Enter starts, Enter adds a line, Esc cancels.
// The dialog has the height mod.json names; its middle scrolls when it holds more
// than that. Under COMPACT_WIDTH it becomes one column of large targets.
import { View, div, image } from "gpui-kit";
import { v_flex, h_flex, TextareaState, Textarea } from "gpui-base";
import { run, props, closeOverlay, theme, spaces, focused, panes, terminals, notify, exec, hc, pickFolder, readTextFile, writeTextFile, home, shared, setShared, settings, window } from "herdr";
import { bestMatches, chooseFolder, completion, folderChoices, matchingSkills, mention, pathEntries, promptFolder, sameFolder, skillMention, startArgv, windowsShell } from "./folder.js";

// Filled in by "foreman setup" with this machine's node and foreman paths.
const NODE = "__NODE__";
const BIN = "__BIN__";

const RECENT = 4;
const HINTS = 5;
// Narrower than this (a small window; a tablet or a phone, should mods run
// there) the prompt is one column and every target is at least TAP high.
const COMPACT_WIDTH = 520;
const TAP = 44;
// Rows of the task box; the box is as tall as its rows.
const ROWS = 8;
const COMPACT_ROWS = 6;

// Where the terminal the prompt was opened from is now (see folder.js).
const folder = (origin) => chooseFolder({ origin, panes: panes(), spaces: spaces() }).folder;
// The space the prompt was opened from, and whether it is on this computer.
const spaceOf = (origin) => spaces().find((s) => s.id === origin?.space) ?? spaces().find((s) => s.active) ?? null;
const local = (origin) => !spaceOf(origin)?.machine;

const forward = (p) => p.replace(/\\/g, "/");
const firstLine = (text) => text.split(/\r?\n/).find((l) => l.trim())?.trim() ?? "";
const readyKinds = (agents) => agents.filter((a) => a.status === "ready").map((a) => a.kind);
const clip = (text, n) => (text.length > n ? `${text.slice(0, n - 1)}…` : text);

// The key that accepts the first suggestion, bound once; null: none could be.
let completeKey;
function bindComplete(cx) {
  if (completeKey !== undefined) return completeKey;
  completeKey = null;
  for (const [keystroke, label] of [["tab", "Tab"], ["ctrl-space", "Ctrl+Space"]]) {
    try {
      // "> Input": as deep as the textarea's own binding for the key, so ours is asked first.
      cx.bind_keys([{ keystroke, action: "foreman_complete", context: "ForemanHints > Input" }]);
      completeKey = label;
      break;
    } catch { /* try the next key */ }
  }
  return completeKey;
}

export default class Foreman extends View {
  init(_props, cx) {
    this.text = "";
    this.started = false;
    this.problem = null;      // why Start cannot work, shown inline
    this.leader = "claude";   // the leader for this task; configLeader is what foreman uses anyway
    this.configLeader = "claude";
    this.ready = null;        // agents that can lead (ready ones), once listed
    this.branches = null;     // local branches of the folder, once listed
    this.base = null;         // chosen base branch; null: the current branch
    this.menu = null;         // which pill's choices are open: "leader" or "branch"
    this.recent = [];
    this.files = null;        // tracked files of the folder, for @ hints
    this.skills = { items: null, loading: false };
    this.drafted = null;      // what the draft file holds now (null: no file)
    this.compact = false;     // the dialog is narrower than COMPACT_WIDTH
    // Where the prompt was opened from, kept even if focus moves while typing.
    this.origin = focused();
    this.where = folder(this.origin);
    // What the app said then: a change later means the terminal moved (see submit).
    this.seen = this.where;
    this.picked = false;      // chosen with the folder pill: kept
    this.prefs = { answer: false, uncommitted: false, ...(shared("foreman.prefs") ?? {}) };
    this.dir = `${forward(home())}/.herdr-foreman`;
    // "launcher" in foreman's config.json: a terminal named foreman kept open for
    // the Herdr phone app. null until config.json is read.
    this.launcher = null;
    this.saving = Promise.resolve();

    this.input = TextareaState.new({ placeholder: "What should be done? Use @file or /skill.", rows: ROWS });
    this.input.on("change", (_e, cx) => { this.text = this.input.value(); cx.notify(); });
    // The box's border turns accent while it has the keyboard; the state knows, the frame does not.
    this.inputFocused = true;
    this.input.on("focus", (_e, cx) => { this.inputFocused = true; cx.notify(); });
    this.input.on("blur", (_e, cx) => { this.inputFocused = false; cx.notify(); });
    // Enter adds a line; Ctrl+Enter (Cmd on a Mac) starts.
    this.input.on("submit", (e) => {
      if (e?.secondary) this.submit();
      else this.input.replace("\n");
    });
    this.input.focus();
    this.completeKey = bindComplete(cx);
    this.target = null;       // the suggestion the key accepts, as last drawn
    cx.timer.after(600, () => this.input.focus());
    this.handle = cx.focus_handle();
    // A switch row takes the keyboard when clicked or tabbed to; Space or Enter flips it.
    this.rowFocus = { answer: cx.focus_handle(), uncommitted: cx.focus_handle(), launcher: cx.focus_handle() };
    this.acx = cx;
    cx.spawn(async (cx) => { await this.load(); cx.notify(); });
    cx.spawn(async (cx) => { await this.loadBranches(); cx.notify(); });
    cx.spawn(async (cx) => { await this.loadAgents(cx); });
    cx.spawn(async (cx) => { await this.readPromptFolder(); cx.notify(); });
  }

  // A PowerShell started without Herdr's prompt hook (a tab opened with a
  // command, or one from before this foreman) never tells Herdr about a cd, so
  // the app keeps reporting where it started. Its last "PS C:\...>" line says
  // where it is, and that wins when it differs.
  async readPromptFolder() {
    const t = this.origin?.terminal;
    if (window()?.platform !== "windows" || !t || !local(this.origin)) return;
    const r = await hc(["read", t, "--lines", "20"]).catch(() => null);
    const there = r?.code === 0 ? promptFolder(r.stdout) : null;
    if (there && !this.picked && !sameFolder(there, this.where)) await this.useFolder(there);
  }

  // Work in another folder: its branches, files and checks start over.
  async useFolder(where) {
    this.where = where;
    this.base = null;
    this.branches = null;
    this.files = null;
    this.skills = { items: null, loading: false };
    if (this.menu === "branch" || this.menu === "folder") this.menu = null;
    this.acx.notify();
    const problem = await this.check();
    if (this.where !== where) return;
    this.problem = problem;
    await this.loadBranches();
    this.acx.notify();
  }

  // Draft, recent tasks, the leader, and whether a task can start at all.
  async load() {
    const read = async (name) => (await readTextFile(`${this.dir}/${name}`).catch(() => null)) ?? null;
    const [draft, recent, config] = await Promise.all([read("draft"), read("recent.json"), read("config.json")]);
    this.drafted = draft;
    this.recentText = recent;
    try { this.recent = JSON.parse(recent ?? "[]").filter((t) => typeof t === "string").slice(0, RECENT); } catch { /* start over */ }
    try { this.configLeader = JSON.parse(config ?? "{}").leader || "claude"; } catch { /* keep the default */ }
    try { this.launcher = JSON.parse(config ?? "{}").launcher === true; } catch { this.launcher = false; }
    this.leader = this.configLeader;
    if (draft?.trim() && !this.text) { this.input.set_value(draft); this.text = draft; }
    // The folder may change meanwhile (useFolder checks the new one itself).
    const where = this.where;
    const problem = await this.check();
    if (this.where === where) this.problem = problem;
  }

  // What the pills can offer: the local branches, and the agents that are ready to
  // lead. Each comes on its own, so the branches never wait for the agents. Either
  // may stay empty (an old foreman, no git); the pills then just show the current value.
  async loadBranches() {
    const where = this.where;
    if (!where) return;
    const r = await exec("git", ["branch", "--format=%(refname:short)"], { cwd: where }).catch(() => null);
    if (this.where !== where) return;
    this.branches = r?.code === 0 ? r.stdout.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("(")) : [];
  }

  // Asking every agent takes seconds (some list their models slowly), so the list
  // foreman kept last time shows at once and the fresh answer replaces it.
  async loadAgents(cx) {
    if (NODE.startsWith("__") || BIN.startsWith("__") || !this.where) return;
    const kept = await readTextFile(`${this.dir}/agents.json`).catch(() => null);
    try {
      const agents = JSON.parse(kept ?? "null")?.agents;
      if (Array.isArray(agents)) { this.ready = readyKinds(agents); cx.notify(); }
    } catch { /* asked below */ }
    const r = await exec(NODE, [BIN, "agents", "--json", "--quick"], { cwd: this.where }).catch(() => null);
    try {
      if (r?.code === 0) this.ready = readyKinds(JSON.parse(r.stdout));
    } catch { /* keep what was kept */ }
    if (!this.ready) this.ready = [];
    cx.notify();
  }

  // The leader foreman uses anyway comes first when it is not among the ready ones.
  leaderChoices() {
    if (!this.ready) return null;
    return this.ready.includes(this.configLeader) ? this.ready : [this.configLeader, ...this.ready];
  }

  async check() {
    if (NODE.startsWith("__") || BIN.startsWith("__")) return 'foreman is not set up: type "foreman setup" in a terminal.';
    if (!this.where) return "Open a terminal in your project folder first, then press the key again.";
    const node = await exec(NODE, ["--version"]).catch(() => null);
    if (node?.code !== 0 || (await readTextFile(BIN).catch(() => null)) === null) {
      return 'foreman or node moved or was removed: type "foreman setup" in a terminal to repair this prompt.';
    }
    const git = await exec("git", ["rev-parse", "--show-toplevel"], { cwd: this.where }).catch(() => null);
    if (git === null) return "git is not installed or not on PATH.";
    if (git.code !== 0) return "This folder is not a git repository. Open your project folder, or run git init.";
    this.files = null;
    return null;
  }

  // Tracked files of the folder, listed once, for @ hints.
  async loadFiles() {
    const where = this.where;
    if (this.files || this.loadingFiles || !where) return;
    this.loadingFiles = true;
    const r = await exec("git", ["ls-files", "--cached", "--others", "--exclude-standard"], { cwd: where }).catch(() => null);
    this.loadingFiles = false;
    if (this.where === where) this.files = r?.code === 0 ? pathEntries(r.stdout.split(/\r?\n/).filter(Boolean)) : [];
  }

  hints() {
    const word = mention(this.text);
    if (word === null) return [];
    if (!this.files) { this.acx.spawn(async (cx) => { await this.loadFiles(); cx.notify(); }); return []; }
    return bestMatches(this.files, word, HINTS, { paths: true });
  }

  skillHints(word) {
    if (word === null || !this.where) return [];
    const cache = this.skills;
    if (cache.items) return matchingSkills(cache.items, word, HINTS);
    if (cache.loading) return [];
    cache.loading = true;
    const where = this.where;
    this.acx.spawn(async (cx) => {
      const r = await exec(NODE, [BIN, "skills", "--json", "--cwd", where]).catch(() => null);
      if (this.skills !== cache) return;
      cache.items = [];
      try {
        const items = r?.code === 0 ? JSON.parse(r.stdout)?.skills : null;
        if (Array.isArray(items)) cache.items = items.filter((item) => typeof item?.name === "string");
      } catch { /* Older foreman may not support skills. */ }
      cx.notify();
    });
    return [];
  }

  // Puts a suggestion in place of the word being typed, the caret after it.
  accept(value) {
    const change = completion(this.text, value);
    if (!change) return;
    this.input.set_selected_range({ start: change.start, end: change.end });
    this.input.replace(change.insert);
    this.text = this.input.value();
    this.input.focus();
  }

  // The completion key: only with the caret at the end, where the word being
  // completed is; otherwise the key does what it always did.
  complete(cx) {
    const caret = this.input.selected_range();
    if (this.target === null || caret.start !== this.text.length || caret.end !== this.text.length) return cx.propagate();
    this.accept(this.target);
    cx.notify();
  }

  // The draft survives Esc and a closed window; Start clears it.
  async saveDraft(text) {
    const next = text.trim() ? text : "";
    if (next === (this.drafted ?? "")) return;
    try {
      await writeTextFile(`${this.dir}/draft`, next, this.drafted);
      this.drafted = next;
    } catch { /* the folder is missing or the draft changed elsewhere: not worth a message */ }
  }

  async remember(task) {
    const list = [task, ...this.recent.filter((t) => t !== task)].slice(0, RECENT);
    try { await writeTextFile(`${this.dir}/recent.json`, JSON.stringify(list), this.recentText ?? null); } catch { /* not important */ }
  }

  // The switch saves at once, through foreman itself ("foreman launcher on|off"):
  // it writes config.json the way setup does, and opens or closes the launcher.
  // Flips are sent one after another; one that fails is turned back.
  setLauncher(on, hcx) {
    if (NODE.startsWith("__") || BIN.startsWith("__")) return;
    this.launcher = on;
    hcx.notify();
    this.saving = this.saving.then(async () => {
      const r = await exec(NODE, [BIN, "launcher", on ? "on" : "off", "--json"]).catch((err) => ({ code: 1, stderr: String(err?.message ?? err) }));
      let res = null;
      try { res = JSON.parse(r?.stdout ?? ""); } catch { /* not saved: said below */ }
      if (r?.code === 0 && res) return;
      // Saved, but the launcher did not open: the switch stays, the reason is shown.
      // Not saved at all: the switch goes back.
      if (!res) this.launcher = !on;
      const why = res?.reason ?? firstLine(r?.stderr ?? "") ?? "";
      notify({ title: "foreman: phone launcher", body: why || "foreman did not answer.", level: "error", timeout: 15000 });
      this.acx.notify();
    });
  }

  cancel() {
    this.saveDraft(this.text);
    closeOverlay(props().overlay);
  }

  close() {
    if (!this.started) return this.saveDraft(this.text);
  }

  async submit() {
    const task = this.text.trim();
    if (!task || this.problem || this.started) return;
    this.started = true;
    const f = this.origin;
    // The terminal moved while the task was typed (Herdr learned of a cd): the
    // prompt shows the new folder with its checks and starts on the next press.
    const now = folder(f);
    if (!this.picked && now && !sameFolder(now, this.seen) && !sameFolder(now, this.where)) {
      this.seen = now;
      this.started = false;
      notify({ title: "foreman", body: `The terminal is now in ${now}. Check the folder and press Start again.`, level: "info" });
      await this.useFolder(now);
      return;
    }
    const where = this.where;
    const flags = ["--backend", "app", ...(this.leader !== this.configLeader ? ["--leader", this.leader] : []), ...(this.base ? ["--base", this.base] : []), ...(this.prefs.answer ? ["--auto-answer"] : ["--no-auto-answer"]), ...(this.prefs.uncommitted ? ["--include-uncommitted"] : ["--no-include-uncommitted"]), "--report-status"];
    // On Windows the tab is a PowerShell that keeps telling Herdr its folder,
    // and the task reaches foreman in a file (see startArgv in folder.js).
    const windows = window()?.platform === "windows" && local(f);
    let taskFile = null;
    if (windows) {
      taskFile = `${this.dir}/prompt-task-${Date.now()}.md`;
      try {
        await writeTextFile(taskFile, task, null);
      } catch (err) {
        this.started = false;
        notify({ title: "foreman could not start", body: `Cannot write the task to ${taskFile}: ${String(err?.message ?? err)}`, level: "error", timeout: 15000 });
        return;
      }
    }
    const shell = windowsShell(terminals().find((t) => t.address === f?.terminal)?.argv?.[0]);
    const argv = startArgv({ windows, shell, nodePath: NODE, binPath: BIN, flags, task, taskFile });
    setShared("foreman.prefs", this.prefs);
    this.remember(task);
    this.saveDraft("");
    closeOverlay(props().overlay);
    try {
      // A terminal of its own: no time limit, and foreman opens the leader tab, then ends.
      run("tab.new", { name: "foreman", space: f?.space, folder: where, argv });
      // Only the start of the tab is known here: the tab itself reports how it
      // ended (--report-status: done, or error with the reason) on every client.
      notify({ title: "foreman", body: `Starting: ${clip(firstLine(task), 80)}`, level: "info" });
    } catch (err) {
      notify({ title: "foreman could not start", body: String(err?.message ?? err), level: "error", timeout: 15000 });
    }
  }

  key(e, cx) {
    if (e.key === "escape") { this.cancel(); cx.stop_propagation(); }
  }

  // The width the dialog really got, with the app zoom taken out. Redraws only
  // when it crosses COMPACT_WIDTH.
  resized(size, cx) {
    const compact = size.width / (Number(settings()?.zoom) || 1) < COMPACT_WIDTH;
    if (compact !== this.compact) {
      this.compact = compact;
      this.input.set_rows(compact ? COMPACT_ROWS : ROWS);
      cx.notify();
    }
  }

  // The git branch of the terminal the prompt was opened from, if the app knows
  // it; none when the task runs in another folder than the one the app reports.
  branch() {
    const f = this.origin;
    const pane = f?.pane ? panes().find((p) => p.pane === f.pane) : null;
    const reported = pane?.cwd ?? f?.cwd;
    if (reported && !sameFolder(reported, this.where)) return null;
    return pane?.branch ?? spaces().find((s) => s.id === f?.space)?.branch ?? null;
  }

  render(cx) {
    const t = theme();
    const ready = Boolean(this.text.trim()) && !this.problem;
    const lines = this.text.trim() ? this.text.split(/\r?\n/).length : 0;
    const chars = this.text.trim().length;

    // Narrow: one column, and pills, chips, switch rows and buttons at least TAP high.
    const compact = this.compact;
    const tall = (el) => el.when(compact, (e) => e.min_h(TAP));
    const pill = (...children) => tall(h_flex().items_center().gap(6).px(compact ? 12 : 8).py(4).rounded(6).bg(t.raised).border_1().border_color(t.border)
      .text_size(11.5).text_color(t.muted).min_w(0)).children(children);
    const cap = (text) => div().px(6).py(2).rounded(4).bg(t.raised).border_1().border_color(t.border).text_size(10.5).text_color(t.muted).child(text);
    const hint = (caps, text) => h_flex().items_center().gap(4).children(caps.map(cap)).child(div().pl(2).text_size(11).text_color(t.dim).child(text));
    const button = (id, text, primary, enabled, action) => h_flex().id(id).h(compact ? TAP : 32).px(16).when(compact, (e) => e.flex_1()).items_center().justify_center().rounded(8)
      .border_1().border_color(primary ? t.solid : t.border).bg(primary ? t.solid : t.raised)
      .text_color(primary ? t.solid_foreground : t.foreground).text_size(12.5).font_medium()
      .opacity(enabled ? 1 : 0.4).cursor_pointer().hover((s) => (enabled ? s.opacity(0.88) : s))
      .on_click(() => { if (enabled) action(); }).child(text);
    // A switch row: track and knob, a title, and one line saying what it does. The
    // handler redraws with the context it is given: the one render() got is only
    // good while rendering. Clicking anywhere on the row flips it. Space and Enter on a
    // focused row arrive as a click too (GPUI does that for a clickable element), so a
    // key handler of its own would flip the row twice and look like nothing happened.
    const flip = (name, hcx) => {
      if (name === "launcher") return this.setLauncher(!this.launcher, hcx);
      this.prefs = { ...this.prefs, [name]: !this.prefs[name] };
      hcx.notify();
    };
    const toggle = (id, title, detail, name) => {
      const on = Boolean(name === "launcher" ? this.launcher : this.prefs[name]);
      return tall(h_flex().id(id)).track_focus(this.rowFocus[name]).items_center().gap(12).py(4).px(6).rounded(6).cursor_pointer()
        .hover((s) => s.bg(t.hover)).focus((s) => s.bg(t.hover))
        .on_click((_e, hcx) => flip(name, hcx))
        .child((on ? h_flex().justify_end() : h_flex().justify_start()).w(32).h(18).p(2).flex_shrink_0().rounded_full().items_center().bg(on ? t.solid : t.input).border_1().border_color(on ? t.solid : t.border)
          .child(div().w(12).h(12).rounded_full().bg(on ? t.solid_foreground : t.muted)))
        .child(v_flex().flex_1().min_w(0)
          .child(div().text_size(12.5).text_color(t.foreground).child(title))
          .child(div().text_size(11).text_color(t.dim).child(detail)));
    };
    const chip = (id, text, color, action, chosen = false) => tall(div().id(id)).px(compact ? 14 : 10).py(compact ? 13 : 4).rounded_full().bg(t.raised).border_1().border_color(chosen ? t.accent : t.border)
      .text_size(11.5).text_color(color).truncate().cursor_pointer().hover((s) => s.bg(t.hover)).on_click(action).child(text);
    // A pill that opens its choices below: a label, the value, a caret.
    const open = (name) => (_e, hcx) => { this.menu = this.menu === name ? null : name; hcx.notify(); };
    const pick = (apply) => (_e, hcx) => { apply(); this.menu = null; hcx.notify(); this.input.focus(); };
    const choice = (id, label, value, name) => pill(div().text_color(t.dim).child(label), div().text_color(t.foreground).child(value), div().text_size(11).text_color(t.muted).child(this.menu === name ? "▴" : "▾"))
      .id(id).cursor_pointer().hover((s) => s.bg(t.hover)).on_click(open(name));

    const branch = this.branch();
    const hints = this.hints();
    const skillWord = skillMention(this.text);
    const skillHints = this.skillHints(skillWord);
    this.target = hints[0] ?? skillHints[0]?.name ?? null;
    const takes = this.completeKey && this.target !== null ? `${this.completeKey} takes ${hints.length ? "@" : "/"}${this.target}` : null;
    // The key context, and with it the binding, exists only while there are hints.
    const box = div().w_full().on_action("foreman_complete", (_e, hcx) => this.complete(hcx));
    if (this.target !== null) box.key_context("ForemanHints");
    // The dialog's height comes from mod.json. The header and the buttons keep
    // their place; what is between them (mid) takes the rest and scrolls. A scroll
    // area has no height of its own, so mid must be given one: flex_1 in a full-height body.
    const body = v_flex().id("foreman").track_focus(this.handle).on_key_down((e, cx) => this.key(e, cx))
      .on_size_change((size, cx) => this.resized(size, cx))
      .size_full().min_h(0).p(compact ? 16 : 24).gap(16).bg(t.popover).text_color(t.foreground);
    const mid = v_flex().id("fm-scroll").flex_1().min_h(0).overflow_y_scrollbar().gap(16);

    // Header: mark, title with subtitle, and the leader that will run the task
    // (narrow: the leader pill goes on a line of its own below).
    const leaderPill = choice("fm-leader", "leader", clip(this.leader, 20), "leader").flex_shrink_0();
    body.child(h_flex().flex_shrink_0().items_center().gap(12)
      .child(image("mods/foreman/logo.svg").w(32).h(32).flex_none())
      .child(v_flex().flex_1().min_w(0)
        .child(div().text_size(15).font_semibold().child("New task"))
        .child(div().text_size(11.5).text_color(t.dim).child("A lead agent splits it across your coding agents.")))
      .children(compact ? [] : [leaderPill]));

    // Where it will run: the folder is cut from the left, its end says which project
    // it is. A click offers the folders of the space's terminals, or any other.
    const folderPill = tall(h_flex().id("fm-folder").min_w(0).items_center().gap(6).px(compact ? 12 : 8).py(4).rounded(6).bg(t.raised).border_1().border_color(this.where ? t.border : t.blocked))
      .when(!compact, (e) => e.flex_1())
      .cursor_pointer().hover((s) => s.bg(t.hover)).on_click(open("folder"))
      .child(div().flex_shrink_0().text_size(11.5).text_color(t.dim).child("in"))
      .child(div().flex_1().min_w(0).overflow_hidden().whitespace_nowrap().text_ellipsis_start().text_size(11.5).text_color(this.where ? t.muted : t.blocked).child(this.where ?? "no folder"))
      .child(div().flex_shrink_0().text_size(11).text_color(t.muted).child(this.menu === "folder" ? "▴" : "▾"));
    const branchPill = choice("fm-branch", "branch", clip(this.base ?? branch ?? "current", 28), "branch");
    if (compact) mid.child(v_flex().flex_shrink_0().gap(8).child(leaderPill).child(folderPill).child(branchPill));
    else mid.child(h_flex().flex_shrink_0().items_center().gap(8).child(folderPill).child(branchPill));

    // The open pill's choices, as chips: the leader's agent, or the branch the run starts from and lands on.
    if (this.menu === "leader") {
      const choices = this.leaderChoices();
      const kinds = choices ?? [this.leader];
      mid.child(v_flex().flex_shrink_0().gap(6)
        .child(div().text_size(11).text_color(t.dim).child(choices ? "Which agent leads this task" : "Which agent leads this task (looking for ready agents...)"))
        .child(h_flex().flex_wrap().gap(6).children(kinds.map((k, i) => chip(`fm-kind-${i}`, k, k === this.leader ? t.foreground : t.muted, pick(() => { this.leader = k; }), k === this.leader)))));
    } else if (this.menu === "branch") {
      const current = this.base ?? branch;
      const names = [...new Set([...(current ? [current] : []), ...(this.branches ?? [])])];
      mid.child(v_flex().flex_shrink_0().gap(6)
        .child(div().text_size(11).text_color(t.dim).child(names.length ? "Workers start from this branch, and the result is merged back into it" : "No local branches found"))
        .child(h_flex().flex_wrap().gap(6).children(names.slice(0, 24).map((b, i) => chip(`fm-base-${i}`, clip(b, 32), b === current ? t.foreground : t.muted, pick(() => { this.base = b === branch ? null : b; }), b === current))))
        .children(names.length > 24 ? [div().text_size(11).text_color(t.dim).child(`${names.length - 24} more branches not shown`)] : []));
    } else if (this.menu === "folder") {
      // The person's choice stays: neither the terminal's prompt line nor a later cd replaces it.
      const use = (where) => { this.picked = true; this.acx.spawn(async (cx) => { await this.useFolder(where); cx.notify(); }); };
      const others = folderChoices({ space: spaceOf(this.origin), panes: panes(), current: this.where, skip: `${this.dir}/worktrees` });
      const browse = (_e, hcx) => {
        this.menu = null;
        hcx.notify();
        this.acx.spawn(async (cx) => {
          const chosen = await pickFolder({ prompt: "Use this folder" }).catch(() => null);
          if (chosen) use(chosen);
          this.input.focus();
          cx.notify();
        });
      };
      mid.child(v_flex().flex_shrink_0().gap(6)
        .child(div().text_size(11).text_color(t.dim).child(others.length ? "Run the task in a folder your terminals are in, or choose another" : "Run the task in another folder"))
        .child(h_flex().flex_wrap().gap(6)
          .children(others.slice(0, 12).map((p, i) => chip(`fm-folder-${i}`, p.length > 48 ? `…${p.slice(-47)}` : p, t.muted, pick(() => use(p)))))
          .children(local(this.origin) ? [chip("fm-folder-pick", "Choose a folder…", t.accent, browse)] : [])));
    }

    if (this.problem) {
      mid.child(h_flex().flex_shrink_0().items_start().gap(10).px(12).py(10).rounded(8).bg(t.raised).border_1().border_color(t.blocked)
        .child(div().w(18).h(18).flex_shrink_0().rounded_full().bg(t.blocked).flex().items_center().justify_center().text_size(11).font_semibold().text_color(t.background).child("!"))
        .child(div().flex_1().min_w(0).text_size(12).text_color(t.foreground).child(this.problem)));
    }

    // The task box, with a quiet border that turns accent on focus, and a count.
    // Its height is its rows (ROWS, fewer when narrow).
    mid.child(v_flex().flex_shrink_0().gap(6)
      .child(box.child(Textarea.new(this.input).w_full().p(12).rounded(10).border_1().border_color(this.inputFocused ? t.accent : t.border)
        .bg(t.background).text_size(12.8).text_color(t.foreground)))
      .child(h_flex().items_center().px(2)
        .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(takes ? `${takes}, or pick below.`
          : mention(this.text) !== null ? "Pick a file below, or keep typing."
          : skillHints.length ? "Pick a skill or command below, or keep typing." : "Type @ for files or / for skills and commands."))
        .child(div().text_size(11).text_color(t.dim).child(`${chars} chars · ${lines} ${lines === 1 ? "line" : "lines"}`))));

    if (hints.length) {
      mid.child(h_flex().flex_shrink_0().flex_wrap().gap(6).children(hints.map((f, i) => chip(`fm-hint-${i}`, `@${f}`, t.accent, () => this.accept(f), i === 0 && Boolean(takes)))));
    } else if (skillHints.length) {
      mid.child(v_flex().flex_shrink_0().gap(6).children(skillHints.map(({ name, agent, description }, i) =>
        tall(v_flex().id(`fm-skill-${i}`)).w_full().gap(2).px(compact ? 14 : 10).py(compact ? 8 : 4)
          .rounded(8).bg(t.raised).border_1().border_color(i === 0 && takes ? t.accent : t.border).cursor_pointer()
          .hover((s) => s.bg(t.hover)).on_click(() => this.accept(name))
          .child(h_flex().items_center().gap(6)
            .child(div().min_w(0).truncate().text_size(11.5).text_color(t.accent).child(`/${name}`))
            .child(div().flex_shrink_0().rounded_full().px(6).border_1().border_color(t.border).text_size(10).text_color(t.muted).child(agent)))
          .children(description ? [div().min_w(0).truncate().text_size(11).text_color(t.dim).child(description)] : []))));
    } else if (!this.text && this.recent.length) {
      mid.child(v_flex().flex_shrink_0().gap(6)
        .child(div().text_size(11).text_color(t.dim).child("Recent"))
        .child(h_flex().flex_wrap().gap(6).children(this.recent.map((r, i) => chip(`fm-recent-${i}`, clip(firstLine(r), 44), t.muted, () => { this.input.set_value(r); this.text = r; this.input.focus(); })))));
    }

    mid.child(v_flex().flex_shrink_0().gap(4)
      .child(toggle("fm-answer", "Workers answer permission questions automatically", "Workers run in auto-approve mode; pushes and pull requests stay refused.", "answer"))
      .child(toggle("fm-uncommitted", "Include uncommitted changes", "Workers start from a copy that also holds what you have not committed.", "uncommitted"))
      .children(this.launcher === null || NODE.startsWith("__") ? [] : [toggle("fm-launcher", "Phone launcher", this.launcher
        ? "On: a terminal named foreman stays open; send it tasks from the Herdr phone app. Saved for every task."
        : "Off. Turn on to start tasks from the Herdr phone app. Saved for every task.", "launcher")]));
    body.child(mid);

    // Footer: key caps on the left (⌘ on a Mac, Ctrl elsewhere), buttons on the
    // right. Narrow: no key caps (there may be no keyboard), and the two buttons share the row.
    const footer = h_flex().flex_shrink_0().items_center().gap(8).pt(8).border_t_1().border_color(t.border);
    if (!compact) {
      footer.child(h_flex().flex_1().min_w(0).items_center().gap(12)
        .child(hint([window()?.platform === "macos" ? "⌘" : "Ctrl", "Enter"], "start")).child(hint(["Esc"], "cancel")));
    }
    body.child(footer
      .child(button("fm-cancel", "Cancel", false, true, () => this.cancel()))
      .child(button("fm-start", "Start", true, ready, () => this.submit())));
    return body;
  }
}
