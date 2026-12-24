# Beads 1.0 to 1.4 compatibility in Dashboard 0.2.0

The dashboard supports `bd` 1.0.0 and later. We ran its reads and quick actions against the
release binaries of 1.0.0, 1.0.2, 1.0.3, 1.0.4, 1.1.2, 1.2.2, 1.3.1, 1.3.4 and 1.4.2 on macOS.
CI is set up to repeat this on Linux with 1.0.0, 1.2.2, 1.3.1 and 1.4.2.

## Update `bd` from the editor

Run **Beads: Check for bd Updates…**, or select **Update bd** on Overview. The extension shows
the versions and the command, and asks you to confirm. It then runs the command in a terminal
and checks which `bd` runs afterwards.

| Install method | Command |
|---|---|
| Homebrew | `brew upgrade beads` |
| npm | `npm update -g @beads/bd` |
| bun | `bun install -g --trust @beads/bd` |
| Any other | None. The extension opens the [Beads upgrade guide](https://github.com/gastownhall/beads/blob/main/docs/getting-started/upgrading.md). |

At most once a day, the extension asks `formulae.brew.sh` (Homebrew) or `registry.npmjs.org`
(all other methods) for the newest version. It sends no project data. To stop the daily check,
set `beadsDashboard.checkForBdUpdates` to `false`. An update never migrates your database.

## Before you upgrade `bd` to 1.4

Beads 1.4 needs a newer database schema and refuses to read or write an older database until
you run the migration. In our test, a database from bd 1.3.4 moved from schema v66 to v74.

The migration is one-way. After it, bd 1.3.4 refused the database.

1. Stop agents and other programs that use `bd`.
2. If the database syncs with a remote, sync it with your current `bd`. Only one clone may
   migrate. Follow the order in the
   [Beads upgrade guide](https://github.com/gastownhall/beads/blob/main/docs/getting-started/upgrading.md).
3. Copy the `.beads` folder to a place outside the project. For a shared or external Dolt
   server, back up on the server.
4. Update every `bd` that uses the database, including those run by agents, CI and other machines.
5. Run `bd migrate schema` in a terminal.
6. Run `bd recompute-blocked` once. The Beads guide asks for this after upgrading from 1.3.4 or
   earlier, because Ready and Blocked can be wrong without it.
7. Select **Check again** in the dashboard.

The dashboard shows these steps when the schema and your `bd` do not match. It copies the
command but does not run it. It also removes `BD_ALLOW_MIGRATE` and `BD_ALLOW_REMOTE_MIGRATE`
from the environment of each `bd` it starts, because with `BD_ALLOW_MIGRATE=1` a plain
`bd list` migrates the database without asking.

If the database is newer than your `bd`, select **Update bd** or set `beadsDashboard.bdPath` to a
version that can read it.

## What depends on the version

| Area | bd 1.4 | Older bd |
|---|---|---|
| Saving title, description, design or acceptance criteria | Uses `--if-revision`. If someone else changed the same field, the save stops and your draft stays open. | Reads the field and compares it just before saving. A change in the moment between the two can still be overwritten. |
| Changing status or assignee | `bd` checks the old value itself (from 1.3). | Before 1.3: the same read and compare. |
| Gates in the detail pane | Lists the open gates that block the issue, with type and reason. | Not shown: `bd show` does not report them. |
| Notes | Append only. | Append only. |

`bd` 1.0.0 lets one process open an embedded database at a time. The dashboard then runs its
commands one after another, so refreshes are slower. An agent that uses the database at the same
moment can still make a refresh fail.

A revision covers the whole issue, so a claim or a status change also makes it stale. When
only other fields changed, the extension reads the issue again and retries, up to three times.
It reports a conflict only when the field you are editing has changed.

## Fleet and agent harnesses

Fleet reads Claude Code and Codex sessions. It does not read sessions from other harnesses.
Issues that those agents change through `bd` still appear on the Board, in the Roadmap and in
the sidebar.

Fleet follows `CLAUDE_CONFIG_DIR` when it is set for the editor. If session files exist but
cannot be read, Fleet says so instead of showing an empty list.

## Known limits

- **Ready** on Overview comes from `bd stats`; the Board's **Ready only** list comes from
  `bd ready`. They can differ: in our 1.4.2 demo database, `bd stats` reported 18 and
  `bd ready` returned 17.
- The dashboard does not use `bd versions`, `bd connect` or label rename.
- Windows and externally managed shared Dolt servers were not tested with 1.4.

## Run the live checks

Use an official binary and verify its published checksum first. The suites create their own
temporary workspaces. `bd-versions-live` accepts any supported `bd`. The other two need 1.3 or
later, and their server cases need `dolt` 2.6.0 or later on your `PATH`.

```bash
BEADS_COMPAT_BD=/absolute/path/to/bd-1.4.2 \
BEADS_COMPAT_OLD_BD=/absolute/path/to/bd-1.3.1 \
npm test -- --run src/test/bd-versions-live.test.ts src/test/bd-events-live.test.ts src/test/bd-guards-live.test.ts
```

`BEADS_COMPAT_OLD_BD` creates the older database for the migration case. For events journal
behavior, see [Beads 1.3.1 compatibility](BEADS-1.3.1.md).
