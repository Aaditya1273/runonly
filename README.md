# Test selection for agent-volume repos

Your agents open ten times more pull requests. Stop running every test for every one of them.

One step in your existing workflow. It reads the pull request diff, follows the import graph to the test files that can reach the change, and tells you which ones to run. Any runner, any framework that writes JUnit XML.

## Install (shadow mode)

Install the GitHub App. It opens a pull request on your repo that adds one step before your existing test command. Merge it. Nothing is skipped yet: every PR gets a comment showing what would have run, and whether every failure in the full run fell inside that set.

The step the app adds:

```yaml
  - uses: Aaditya1273/runonly@v1
    id: select
  # your existing test step follows, unchanged, writing JUnit XML
```

The post step runs after your tests finish and finds the JUnit file on its own. If your test command does not write JUnit yet, the app's PR adds the reporter flag for vitest, jest or pytest.

## What the comment says

| Changed files | Test files in repo | Would run | Would skip |
|---|---|---|---|
| 2 (2 code) | 49 | 1 (2.0%) | 98.0% |

Then one of:

- **Parity holds.** Every failing test file was inside the selection.
- **Parity broken:** names the failing files the selection would have skipped, and says what that means: no import path leads to them from the diff, so either a flaky test or a dependency the graph cannot see. A file that also fails on the base branch is a flake.
- **No test reaches this change.** The diff touches code no test file imports.
- **Full run kept:** a lockfile, CI config, or test config changed, so everything runs.

Each comment ends with a record digest, the sha256 of the selection record saved as `agentmd-select-record.json` in the runner temp dir.

## Run only the selection

When two weeks of shadow comments show parity holding, the app opens a second pull request that passes the selection to your test command:

```yaml
  - run: <your test command> ${{ steps.select.outputs.files }}
```

Outputs, for teams that wire it by hand: `mode` (select, full, none), `count`, `total`, `files` (space-separated paths). vitest, jest and pytest all take a file list.

## What forces a full run

Changes to lockfiles, `package.json`, `pyproject.toml`, tsconfig, vitest/jest config, workflow files, Dockerfiles, turbo/nx config, eslint config, or `.env` files. Any changed file the graph cannot place also forces a full run.

## Supported today

JavaScript and TypeScript (workspaces via package names, `@/` and `~/` aliases, baseUrl-style `src/` imports) and Python (packages and `from pkg import sub`). File-level selection: a test file runs whole or not at all.

## Price

Shadow mode is free. Public repos are free. Private repos pay 25% of the runner minutes the selection saves, measured from your own JUnit timings.
