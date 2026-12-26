# Testing pi-magus locally

These steps test the `/branches` extension from a local checkout.

## From the repo

```sh
cd ~/Projects/pi-magus
npm install
npm test
npm run check
```

Start pi-bolt with the extension loaded:

```sh
pi-bolt -e ./extensions/branches.ts
```

## Create a branched session

1. Send a message or two in the session.
2. Open `/tree`, jump back to an earlier point, and send a different message.
   This creates a fork in the session.
3. Run `/branches`.

You can also run `/branches` in any existing session that already has forks.

## What to check

- The tree shows branches nested under the branch they forked from, with
  connectors, turn count, and age.
- Child branches show fork provenance above the conversation preview: parent
  branch, fork turn, and age.
- `space` folds and unfolds the selected branch. Branches with children that
  are not on the active path start folded.
- `/` searches messages across branches. `esc` clears the search and keeps the
  selected match.
- `r` turns the selected row into an inline rename field:
  - `enter` saves the name.
  - `esc` cancels.
  - an empty value clears the name.
- `enter` on a branch or message opens the summarize prompt, then jumps there.
- `b` jumps back to the previous position.
- `e` moves to the end of the conversation.
- `esc` closes the overlay.

## Test the pushed `v1` tag

```sh
git clone --branch v1 git@github.com:Tyler-Reagan/pi-magus.git
cd pi-magus
npm install
pi-bolt -e ./extensions/branches.ts
```

## Automated checks

`npm test` covers the pure branch tree model in `lib/tree.ts`.
`npm run check` runs the TypeScript type check. The overlay flows listed above
are manual PTY checks.
