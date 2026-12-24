# Changelog

This file records changes to Beads Dashboard.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the
project uses [semantic versioning](https://semver.org/spec/v2.0.0.html).

## [0.2.0] — unreleased

### Added

- **Ready → Claim → Needs You:** Browse more of Beads' native ready set in Overview, filter the Board to ready work, claim atomically, and see assigned work, blockers and human gates in the sidebar.
- Resolve workspace databases through `bd context`, including worktree redirects and `BEADS_DIR`. Snapshot metadata explains the loaded issue window and the wider project total.
- Fleet now recognizes Codex sessions and opens their transcripts alongside Claude Code workers.
- Fleet transcripts load older events by page. Show all / Show less opens long text, thinking and tool blocks on demand.
- **Beads 1.4 support.** When the database schema and the installed `bd` do not match, the dashboard shows both versions, what to do first and the migration command to copy. It never runs the migration. See [Beads 1.4 compatibility](docs/BEADS-1.4.md).
- **Update `bd` from the editor.** `Beads: Check for bd Updates…` and a button on Overview run the update command for Homebrew, npm or bun after you confirm; other installs open the upgrade guide. A daily check announces each release once. Turn it off with `beadsDashboard.checkForBdUpdates`.
- Saving a title, description, design or acceptance criteria stops if someone else changed that field. Your draft stays open, and you choose which text to keep. `bd` 1.4 makes this check atomic.
- With `bd` 1.4, the detail pane lists the gates that block an issue.
- **Issues and agent sessions link both ways.** An issue lists the Claude Code and Codex sessions that claimed, updated, commented on or closed it, and opens the transcript in place. Fleet rows list their issues, and a board card shows when an agent is working on it. The links come from the `bd` commands in each transcript and the worker's brief; nothing is written to Beads.
- **Messages in Fleet.** Read what agents sent each other, narrow it to one issue, or show only messages with no written reply. The view is read-only.
- **Session handoffs on an issue.** Files in `docs/handoffs/` that name the issue appear newest first with the next step, and open in the editor.
- The detail pane shows every kind of link in both directions, including kinds the dashboard does not know. Graph draws them with **All links**, without moving the issues already on screen.
- **Start an agent from an issue.** **Claude Code** and **Codex** buttons open a terminal with a command that names the issue. Nothing runs until you press Enter. An empty Fleet tab points to the Board to choose an issue.
- **View in Graph** on an issue shows only that issue and what it is linked to, closed issues included.
- CI verifies pinned Beads 1.0.0, 1.2.2, 1.3.1 and 1.4.2 archives before running the isolated live suites.

### Changed

- **The dashboard opens on your last board.** The last data from `bd` is kept in VS Code's workspace storage and shown while `bd` loads the current data. The header says when this is the case.
- The detail pane shows status, priority and assignee once, in one row. Links come before the long text, and lists of more than seven fold.
- Epic progress names every epic, unfinished ones first, and opens the one you click. Burn-up is drawn to a real time scale.
- Lease badges update while visible without Beads polling. The dashboard identifies the last successful refresh and marks retained data stale when a backend read fails.
- Dolt status distinguishes backend health from remote synchronization; Change history states that it includes committed revisions only.
- Concurrent status and assignee edits use Beads preconditions, so a conflict refreshes the issue instead of silently overwriting another actor's change.
- Molecules opens without carrying an unrelated issue detail pane from another tab; its own selected molecule or affected issue can open a detail pane.
- The extension no longer accepts a request to replace an issue's notes. The UI only ever appended them, and `bd` 1.4 refuses the overwrite.
- Fleet says when Claude Code or Codex sessions exist but could not be read, and states that it does not read other agents' sessions.

### Fixed

- A change made from a terminal or by an agent right after a refresh could stay off the board for several minutes.
- Opening the dashboard during startup waited for the first load to finish, then loaded everything a second time.
- With closed issues hidden, the Board said "Nothing finished yet" and Graph said the board had no links. Both now say what is hidden and show it in one click.
- A new dashboard could ignore `beadsDashboard.showClosed` and show closed issues on the Board anyway.
- Some long inputs in agent transcripts and handoff files could make Fleet stop responding.
- The detail pane listed the issues that block an issue under "Blocks". They are now under "Depends on", and "Blocks" lists the issues waiting on this one.
- Fleet lists sessions from every worktree of the repository, not only the open folder.
- The dashboard works with `bd` 1.0.0 to 1.2.2 again: status and assignee changes, the detail pane on 1.0, and refreshes on 1.0.0.
- Fleet missed Claude Code projects whose path contains characters such as `.` or `_`, and ignored `CLAUDE_CONFIG_DIR`.
- Fleet left a worker's brief empty when its session file began with an attachment.
- In a narrow panel the tab bar made the whole page scroll sideways, and an open issue covered the tabs with overlapping text.
- The detail pane reports a failed load and offers Retry. Text fields stay read-only until the full issue has loaded.

### Security

- Development dependencies updated; `npm audit` reports 0 vulnerabilities. A `minimatch` override applies to `@vscode/vsce`.

## [0.1.7] — 2026-10-03

### Fixed

- **Live refresh with Beads 1.3's events journal** ([#18](https://github.com/cuongbphv/beads-ui-vscode-ext/issues/18)).
  Read the CLI's JSON Lines records, detect the effective journal setting, and
  keep disabled journals and older CLIs on the watermark probe. A journal disabled
  mid-session triggers an immediate full refresh before falling back.
- Baseline journal cursors at the current head before a full snapshot, instead of
  replaying historical pages as changes. Recover from `events_journal_truncated`
  with a new baseline and full refresh; retain the 12-tick resync for unjournaled
  sync/SQL writes and recreated journals. Re-detect when the configured CLI changes.
- Recognize direct-server Dolt status without a `mode` field, external-server
  `running`/`version` fields, and Beads 1.3.1's proxied status using `running`, `backend_managed` and
  `backend_running`, including the proxy PID/port, instead of reporting it stopped.
- Include `bd types`' additive `system_types` and normalize custom types reported
  as strings, so the runtime vocabulary contains usable type names.

### Changed

- Qualify the journal path against a real Beads 1.3.1 binary in an isolated
  workspace with an opt-in CLI integration suite. Existing Beads 1.2.2 support
  remains via the watermark fallback. See [compatibility notes](docs/BEADS-1.3.1.md).
- Ignore Beads 1.3's workspace migration gate runtime lock (`.beads.gate.lock`).
- Refresh vulnerable dependency locks, upgrade the VSIX packager to `@vscode/vsce`
  4.0.0 (Node 22, matching the project baseline), and override `@parcel/watcher`
  to the compatible 2.6 line that removes its vulnerable `braces` dependency.

## [0.1.6] — 2026-08-25

### Added

- **Create issues from the UI.** A quick-create command (command palette entry plus a sidebar
  tree plus-button) for a fast title-only add, a full create form in the detail-pane slot for
  everything else, and a quick-add row at the foot of each expanded Board column — all three go
  through the same create plumbing (a silent `bd create` plus a status follow-up, since `bd
  create` itself has no `--status` flag).
- **Inline edit any text field.** Title, description, design, acceptance criteria and notes are
  editable in place in the detail pane, with a Write/Preview toggle for markdown, Ctrl/Cmd+Enter
  to save, and Escape to cancel.
- **Label chips.** Add or remove labels directly on the detail pane, with autocomplete drawn from
  every label already in use on the board — never a hardcoded list — and instant (optimistic)
  updates that roll back with a toast if the write fails.
- **Defer, undefer and reopen actions**, using `bd`'s own dedicated `defer`/`undefer`/`reopen`
  subcommands rather than a generic status change.
- **Dependency editor with an issue picker.** Add or remove a dependency edge from the detail
  pane, choosing the relationship kind — blocks, tracks, related, and seven more — from a picker
  that excludes the current issue and anything already linked; self-edges and unknown types are
  rejected before they ever reach `bd`.
- **Graph view click-to-link.** A Link toggle on the dependency graph lets you click a source
  node, then a target node, and pick an edge kind from a popover — the same dependency actions
  the detail-pane editor uses.
- **Molecules tab.** A new dashboard tab lists running molecules as progress cards (current step,
  stale badge), backed by a read-only snapshot that degrades field-by-field if any one `bd` call
  fails rather than blanking the whole tab.
- **Molecule detail view** — step list with parallel groups and inline gate badges for a selected
  molecule.
- **Wisp strip** on the Molecules tab, with a time-to-live countdown per wisp. `bd` does not emit
  a TTL field for wisps, so the countdown is a UI-side estimate (24h for a molecule, 6h for a
  task), not a value read from `bd` — flagged as such in the code.
- **Gate cards with a Resolve action** on the Molecules tab, for gates awaiting a human.
- **Overview stat card for active molecules.**
- **Blocker inspector** — a "Blocked by" section in the detail pane that walks the full
  transitive chain of what is blocking an issue, not just its direct dependency edges.
- **Health scorecard drawer on Overview** — stale issues, orphans, lint findings and dependency
  cycles, fetched only when you click "Run checks," never on load or on the poll tick.
- **Issue history timeline** in the detail pane, showing what changed and when.
- **Server-side search** kicks in once a workspace is large enough that the dashboard's own
  issue list is truncated, so search still finds issues outside the loaded page.
- **Lease/claim liveness badges** on board cards and the Fleet worker list, showing whether an
  issue's claim is still fresh.
- **Sync status widget** — a read-only `bd dolt status` chip; the dashboard never runs `bd dolt
  push`/`pull` itself.
- **Gate and blocked-issue notifications** (opt-in via `beadsDashboard.notifications`, default
  off) — a toast when a gate needs a human, or, in the stricter mode, when an issue you're
  assigned to or own becomes newly blocked.

### Changed

- **Blocked-by / Depends-on / Why-blocked, consolidated.** The detail pane's "Blocked by" section
  now shows the full transitive blocker chain (previously a separate "Why blocked" section
  duplicated this); the direct dependency list is renamed "Blocks." Overview's Blocked rows now
  carry a one-line "Blocked by `<title>`" hint from the same chain.
- Live-refresh polling now runs through a pluggable strategy with a dormant fast path for a future
  `bd events` command — no behaviour change today, since the installed `bd` CLI does not yet
  support it.

### Fixed

- The assignee field's Escape handler called `blur()` on its way out, which could re-commit a
  stale value; it now only resets the field's local state.
- The Fleet worker list's lease badge could miss a spawn brief that referenced an issue by a
  short-id suffix instead of its full id.

## [0.1.5] — 2026-08-20

### Added

- **Fleet monitor — a fourth dashboard tab.** Answers "what is my agent fleet doing to this
  workspace right now?": which Claude Code sessions are running as orchestrators, which workers
  they spawned, which git worktrees those workers left on disk, and which worktrees are stale (no
  worker still claims them). Sessions and workers are read from Claude Code's own transcript store;
  worktree status comes from `git worktree list` plus `git status`/`git diff --numstat` per
  worktree — none of it is `bd` data, so none of it goes through `BdService`. A 5-second poll is
  the always-on baseline, with a `FileSystemWatcher` on `~/.claude/projects` layered on top as a
  fast path. The worker list sorts by recency and can be filtered by status.
- **Live transcript streaming.** Click a worker or orchestrator row to follow its transcript live,
  streamed from the same JSONL file Claude Code itself writes, with follow-mode auto-scroll that
  releases the moment you scroll up. `thinking`/`tool_use`/`tool_result` render as collapsed,
  colour-coded `<details>` chips (one theme-derived hue per block type, `--color-danger` when a
  tool result errored); `text` and `thinking` render through a small hand-rolled markdown renderer
  — headings, lists, code fences, tables, bold/italic, no third-party dependency — parsed to a
  plain-data AST and drawn as React elements directly, never `dangerouslySetInnerHTML`, because a
  transcript is an agent/tool-controlled channel and this view treats it as such.
- **Move a board card between categories with the keyboard**, not just by dragging, in the narrow
  (stacked-column) layout — the wide layout's drag-and-drop was already keyboard-reachable via the
  existing per-card move action; this closes the gap for small panels.

### Fixed

- The worker list and the transcript pane were flex-column siblings instead of a row at `@3xl`+,
  so the detail panel rendered squeezed under the list instead of beside it.
- The transcript splitter's `ResizeObserver` never attached when the container was conditionally
  absent on first render (loading/empty state), so dragging it to resize did nothing; the container
  now always mounts, matching the rest of the dashboard's own layout pattern.
- A `tool_use` block's JSON input rendered as one unbroken line; it now pretty-prints with
  `JSON.stringify(_, null, 2)` so a multi-property input (an Edit's `old_string`/`new_string`, a
  Bash command plus a description) reads as more than a single scroll-right blob.
- The orchestrator header's worker count reflected whatever filter was applied to the list instead
  of the true total.
- The board's drag ghost sized itself from a hardcoded width instead of the column it was dragged
  out of.
- `.vscodeignore` never listed `.velox/**` alongside the other agent-tooling directories it already
  excluded, so the shipped `.vsix` leaked ~454KB of workspace-local agent-orchestration state
  (roadmaps, `STATUS.md`, run journals) that nothing at runtime reads and that was never meant for
  a Marketplace/Open VSX download.

### Documentation

- The README "See it in action" gallery was missing the Fleet tab entirely — it went straight from
  Graph to the detail pane. Added a real, generated Fleet screenshot and a Fleet worker-transcript
  screenshot (showing the markdown renderer's headings, bold, inline code, a fenced code block, and
  a `✓ PASSED` result), in all three languages, plus a matching image inline in the "Fleet monitor"
  section itself.
- `docs/screenshots/demo.gif` re-recorded against the current UI (30 UI-affecting commits had
  landed since it was last captured).

## [0.1.4] — 2026-08-18

Documentation and repository housekeeping only — not one line under `src/` differs from
0.1.3. The release exists so the Marketplace and Open VSX pages carry the new README.

### Added

- **A public roadmap in the README**, in all three languages. Three tiers on purpose:
  **Planned** links the six issues now open in the tracker, **Exploring** states the
  gate-as-remote-approval direction as a direction — nothing designed, nothing promised —
  and **Not planned** says outright that orchestrating work stays out of scope, so a
  proposal in that direction is not a surprise rejection.
- **`CONTRIBUTING.md`** — the three rules that decide whether a PR is mergeable at all
  (`bd --json` is the only interface, the call chain is one-directional, the design system
  is binding), how to run each suite, and the trap a fresh clone hits: this repo's own
  `.beads/` is gitignored, so `npm run demo:seed` or `bd init` is what gives the dev host
  something to open.
- **Issue templates.** The bug form asks for `bd --version` and the `Beads: Show bd Output
  Log` lines, because nearly every failure here is a `bd` call returning something the UI
  did not expect; the feature form asks which `bd … --json` call would feed the proposal;
  the config routes bugs in `bd` itself upstream instead of into this tracker.

### Changed

- `CONTRIBUTING.md` is excluded from the `.vsix` — nothing at runtime reads it.

## [0.1.3] — 2026-08-18

### Added

- **Gates panel in the sidebar.** The "Needs You" section now lists open human gates
  ahead of assigned issues — a gate blocks real work until someone clears it, so it
  outranks an ordinary row. Each one carries a **Resolve Gate…** action inline and in
  the context menu, and the same list feeds the new status bar gate count.
- **Dependency graph tab.** A fourth tab, **Graph**, draws an issue's blocked-by
  relationships as a layered SVG DAG with a Sugiyama-lite auto-layout. Nodes can be
  dragged to a preferred position, nudged with the arrow keys, and a **Reset layout**
  button drops everything back to the computed positions.
- **Board swimlanes.** A toggle on the Board groups its columns into lanes by taxonomy
  label — `auto-ok`, `auto-partial`, `needs-human` — plus an `unlabeled` lane for
  anything a review pipeline has not tagged yet, ordered so the lanes read left to
  right as "safer to needs attention."
- **Comment and append-notes composer in the detail pane.** Comments render inline with
  a composer underneath, present even at zero comments so it never has to appear out of
  nowhere; a separate "Append to notes" affordance adds to the notes field without
  overwriting what is already there.
- **Status bar item.** Shows the ready-to-work count, plus an open-gate count once any
  exist, and opens the dashboard on click. It stays hidden until the first successful
  load rather than showing a fake zero.
- **Live refresh now watches `.beads/last-touched` directly**, instead of relying only
  on a fixed 5-second poll. An outside change is picked up as soon as the file changes;
  the interval-based poll itself relaxes to six times slower once the watcher has
  proven it fires, rather than disappearing outright.

### Removed

- The external roadmap sync commands (sync status report, export to roadmap, import
  roadmap tasks) and the roadmap seeding script. The capability moves to internal
  development; the extension stays a viewer with quick actions over `bd`.

## [0.1.2] — 2026-08-09

### Added

- **Roadmap timeline rebuilt as a frozen grid.** The task-name column stays put while the
  time axis scrolls, and the seam between them is a splitter you can drag — or nudge with
  the arrow keys, or double-click to send back to its default. The width is remembered
  per panel.
- **Time zoom** — Fit, Days, Weeks or Months. Fit still sizes the plan to the pane; the
  other three pin a fixed scale so two epics can be compared at the same pixels-per-day.
  Tick density follows the zoom, so an axis never crowds itself into unreadable labels.
- **Sorting** — by date, by priority, or by type, applied to both the timeline and the
  List shape so the two never disagree about order. The synthetic "No epic" group stays
  last regardless.
- **Reschedule by dragging a bar's edge.** Dropping it writes through `bd update`:
  `--due` for an issue that already has a due date, `--estimate` for one that does not.
  The bar shows as pending until `bd` confirms, and a rejected edit snaps back.
- **Undo on the confirmation toast.** A reschedule that lands somewhere you did not mean
  is one click from going back: the toast carries an **Undo** that writes the previous
  date or estimate, queued behind anything already in flight on that issue, and stays up
  long enough to be reached. An issue that had no estimate at all is the one case with no
  Undo — `bd update --estimate` stores a zero rather than clearing the field, so there is
  no call that puts it back.
- **A date axis over the timeline**, with a today marker aligned to one clock reading per
  render, so every bar agrees on where "now" is.
- **Resizable detail pane.** Same splitter, same keyboard contract, also remembered.
- Restored panel state is validated rather than trusted: a saved sort or zoom this build
  no longer offers falls back to the default instead of rendering an empty picker, and a
  saved width that is not a positive number falls back instead of reaching the layout as
  `NaNpx`.

### Changed

- **The filter bar is one quiet band instead of eleven controls.** The Epic, Type,
  Assignee and Priority pickers moved into a single **Filters** popover carrying a count
  of what is applied; the band itself is now the search box, that button, and the view
  controls, separated so narrowing the data reads differently from drawing it.
- **Applied filters are listed as chips** under the band and each one removes itself in a
  click, so a filter can no longer be forgotten inside a collapsed picker. "Clear all"
  drops every filter but leaves closed issues showing — clearing must not hide rows you
  asked to see.
- The `Closed` checkbox moved into the popover. What is on screen instead is the
  consequence: the Roadmap's "N closed hidden — show" pill when they are hidden, a
  `Closed shown` chip when they are not.
- Each picker in the popover now has a visible `<label>`. They previously carried an
  `aria-label` and no visible text, which read as four unlabelled boxes.

### Fixed

- An epic filter surviving the disappearance of its epic — after a delete, or a refresh
  that no longer carries it — left the picker looking unset while it went on hiding every
  row. It is now listed by id in the chip row, and removable from there.

## [0.1.1] — 2026-08-04

### Fixed

- Every image and repository link in the README is now an absolute URL pinned to the
  `main` branch. `vsce` rewrites relative paths to `.../raw/HEAD/...` at packaging
  time, and `HEAD` resolves to whatever the default branch happens to be when the
  page is viewed — so the screenshots and the demo GIF could render as broken images
  on the Marketplace listing.
- Dropped two links to a git-ignored directory, which therefore resolved on no
  branch at all.

## [0.1.0] — 2026-08-04

First public release.

### Added

- **Overview** — totals, ready/blocked/overdue counters, status donut, priority mix,
  issue-type breakdown, workload per assignee, and a cumulative burn-up.
- **Roadmap** — Epic → Task timeline with a today marker, per-epic progress rollups,
  and a List shape for plans too short to draw as a timeline.
- **Board** — kanban columns derived at runtime from your project's status
  *categories*, so a custom status lands in the right column instead of a
  hardcoded one. Drag a card to change its status.
- **Sidebar** — a "Needs You" view for issues assigned to you, and an
  "Epics & Milestones" view carrying the plan plus an Unassigned triage queue.
- **Detail pane** — description, design, acceptance criteria, dependencies, parent,
  estimate and due date, with status, priority and assignee editable in place.
- **Live refresh** — changes made outside the editor, by an agent or a teammate or
  your own terminal, appear on their own within a few seconds. Each check is a
  single `bd list --limit 1`; the full reload runs only when something changed, and
  nothing is checked while every Beads view is hidden or the window is in the
  background. Set `beadsDashboard.pollIntervalSeconds` to `0` to switch it off.
- Roadmap sync commands — status report, export to roadmap, import roadmap tasks
  (removed after 0.1.2).
- Settings: `bdPath`, `defaultTab`, `issueLimit`, `pollIntervalSeconds`, `showClosed`,
  `assignee`.

### Notes

- Everything is read and written through `bd --json`. The extension never reads
  `.beads/issues.jsonl` or the Dolt files directly — that export has auto-refresh off
  by default and upstream declares direct readers incompatible.
- Colours come from your theme's `--vscode-*` variables, including the categorical
  chart palette; nothing is hardcoded and no remote asset is loaded.
- Requires the [`bd` CLI](https://github.com/steveyegge/beads) on your `PATH` and a
  workspace folder containing a `.beads` directory.
