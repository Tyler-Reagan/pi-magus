# pi-magus

Extensions and code for a custom UI for the pi / pi-bolt agent harness.

## Components

### Dialog conventions

Dialogs are either **inline** or **popup** (contract and helpers in `lib/dialog.ts`):

- **Inline** (no overlay): a linear flow or something tightly tied to the
  conversation. It replaces the composer area while the transcript stays
  visible above. Examples: `/answer` and `/loop` setup in `agent-primitives`.
- **Popup** (`popupDialog`, `overlay: true`): browsing or showing all content
  up front, like a legend. It floats centered over the transcript. Examples:
  `/files`, `/branches`, `/shortcuts`.

Popup dialogs share the rounded frame language (top border, title row,
dividers, footer row, bottom border) via `dialogFrame`. Inline dialogs in
`agent-primitives` draw their own matching rounded boxes.

### Startup header

Replaces the startup TUI header with the star-surrounded, gradient `MAGUS` wordmark.

### Whimsy working messages

Sets a random wizard-themed working message on `turn_start` and resets it on `turn_end`.

### `/branches`: improved tree view

A session branch browser for the current session: branches split off the branch
they branched from and fold so long sessions stay readable.

- **Hierarchy**: nested branches are indented with tree connectors. Each row
  shows the branch's turn count and age (no token/cost stats). A `›` marker
  follows the selection; active and previous branches keep `●` / `↩` markers.
- **Icons**: Nerd Font branch icons are on by default. Disable them with
  `{ "magus": { "branches": { "icons": false } } }` in
  `~/.pi/agent/settings.json` or `.pi/settings.json`.
- **Branches vs forks**: `/branches` shows branches inside the current session.
  Forks made with `/fork`, `/clone`, `/fork-split` or `/clone-split` are separate session files
  and a separate concept.
- **Branch provenance**: child branches show where and when they branched from
  their parent in the preview header (parent branch, turn, age).
- **Collapse**: branches with children that are not on the active path are
  folded by default; `space` toggles the selected branch, and `←` / `→` fold
  it or step to its parent / first child.
- **Search**: `/` searches your messages and the agent's last replies across
  every branch. `esc` clears the search while keeping the selected match.
- **Inline rename**: `r` turns the selected row into an input field. `enter`
  saves, `esc` cancels, an empty value clears the name.
- **Jumps**: `enter` jumps to the selected branch or message, using the same
  summarize-or-not choice as `/tree`. `b` jumps back to where you came from.

### Keys

```
↑↓ move · tab preview/branches · ←→ fold/parent/first child · enter jump there
space fold · / search · r rename · b back · e last message · esc close
```

### `/powerline`: status bar & rounded editor border

Powerline-style status bar with a rounded editor border (`╭─╮`) and responsive segment dropping for narrow Rex split panes.

- **Segments**: `model`, `thinking`, `path`, `git` (branch via Pi's footer provider; optional dirty/staged counts), `subagents` (tracks `pi-subagents` via `pi.events`), `context_pct`, `token_in`, `token_out`, `cache_read`, `cache_write`, `cost`, `extension_statuses`.
- **Commands**: `/powerline` (toggle), `/powerline <default|minimal|compact|full|nerd>`, `/powerline placement <above|below|toggle>`, `/powerline indicator <editor-border|above-powerline|toggle>`, `/powerline git-status <on|off|toggle>`, `/powerline reload`.
- **Config** (`~/.pi/agent/settings.json` or `.pi/settings.json` under `magus.powerline`):
  ```json
  {
    "magus": {
      "powerline": {
        "preset": "default",
        "placement": "below",
        "workingIndicatorPlacement": "editor-border",
        "gitStatus": false,
        "disabledSegments": []
      }
    }
  }
  ```

### `/edit`: open files in Rex

Opens a file in `$VISUAL`/`$EDITOR` (falling back to the first of `vim`, `nvim`, `nano`, `vi` on `PATH`) in a Rex split beside pi.

- `/edit src/a.ts:42` opens at a line.
- `/edit` picks from files pi edited or wrote this session (most recent first).
- `Cmd+Shift+E` opens the file pi changed last, at the changed line.

Requires running inside Rex (`REX_BLOCK`) and the `rex` CLI on `PATH`.

### `/diff`: review locally modified files in Rex

Opens a picker of files with git status (the same set `/files` marks) and hands the choice to `leaf diff` in a Rex split beside pi.

```
↑↓ move · enter diff · esc close
```

Enter on a file diffs that file; Enter on the first row (`All changes`) diffs the whole working tree, including untracked files. Deleted files open the whole diff because `leaf` refuses a deleted path. `/diff` says `Working tree clean.` when nothing is changed. Needs `rex` and `leaf`.

### `/files`: find, view, edit and diff files in Rex

Opens a tree browser with changed files first, then files pi touched this session, then the rest of the repo. Files open in a Rex split beside pi.

- `/files` or `Cmd+Shift+O` opens the picker popup. Type to filter the whole tree.
- `/files ~/Downloads/paper.pdf` views any file directly, including gitignored ones.
- Folders on the path to changed files start open; Enter or Left/Right folds folders, Enter views a file.

```
↑↓ move · enter open · ←→ fold · Cmd+Shift+E edit · Cmd+Shift+R diff · tab @mention · esc close
```

Changed files show a colored git badge (`M` modified, `A` added, `D` deleted, `R` renamed, `?` untracked, `!` conflict), folders show how many changed files they contain, and the title shows the total changed count. The hint row wraps instead of clipping on narrow terminals.

Nerd Font folder, status and file-type icons are on by default. Disable them in `~/.pi/agent/settings.json` or `.pi/settings.json` if your terminal lacks a patched font:

```json
{ "magus": { "files": { "icons": false } } }
```

For a deleted file, diff opens the whole working-tree diff.

Requires running inside Rex (`REX_BLOCK`), with the `rex` and `leaf` CLIs on `PATH`.

### `/shortcuts`: shortcut help and rebinding

`Cmd+Shift+H` or `/shortcuts` opens a popup listing Pi extension shortcuts grouped by extension (not Rex or macOS shortcuts). Select a shortcut and press Enter to rebind it; empty input resets to the default. Conflicting keys are flagged live; pressing Enter once warns and a second Enter saves anyway. Changes are saved to each shortcut's config file (`~/.pi/agent/pi-magus-shortcuts.json`, `web-search.json`, or `rpiv-todo/config.json`) and apply after `/reload`.

### `/fork-split` and `/clone-split`: fork or clone into a Rex pane

`/fork` and `/clone`, but the new session opens in a pane beside this one, so the original stays open.

- `/fork-split` asks which of your messages to fork before. The new pane holds the history before it, with the message in its editor, unsent.
- `/clone-split` copies the active branch up to where you are now.
- Both take one optional direction: `r` (default), `l`, `u`, `d`, or the full words.

Requires running inside Rex (`REX_BLOCK`) and the `rex` CLI on `PATH`. The session needs at least one message.

## Install

Install the package with pi-bolt:

```sh
pi-bolt install npm:pi-magus
# or from git
pi-bolt install git:github.com/Tyler-Reagan/pi-magus
```

Or try it locally without installing:

```sh
pi-bolt -e ./extensions/branches.ts
```

Then run `/branches` in a session.

## Development

```sh
pnpm install
pnpm test
pnpm run check
```

## Credits

Inspired by [builtbyleo/pi-branches](https://github.com/builtbyleo/pi-branches) (MIT).
