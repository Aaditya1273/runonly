# Test selection for agent-volume repos

Your agents open ten times more pull requests. Stop running every test for every one of them.

One step in your existing workflow. It reads the pull request diff, follows the import graph to the test files that can reach the change, and tells you which ones to run. Any runner, any framework that writes JUnit XML.

## Install (shadow mode)

Install the GitHub App. It opens a pull request on your repo that adds one step before your existing test command. Merge it. Nothing is skipped yet: every PR gets a comment showing what would have run, and whether every failure in the full run fell inside that set.

The step the app adds:

```yaml
  - uses: runonly/runonly@v1
    id: select
  # your existing test step follows, unchanged, writing JUnit XML
```

The post step runs after your tests finish and finds the JUnit file on its own. If your test command names vitest, pytest or `node --test` and does not write JUnit yet, the app's PR adds the reporter flag; a command that hides its runner (`npm test`, jest) is left alone and the first comment says what to add.

## What the comment says

| Changed files | Test files in repo | Would run | Would skip |
|---|---|---|---|
| 2 (2 code) | 49 | 1 (2.0%) | 98.0% |

Then one of:

- **Parity holds.** Every failing test file was inside the selection.
- **Parity broken:** names the failing files the selection would have skipped, and says what that means: no import path leads to them from the diff, so either a flaky test or a dependency the graph cannot see. A file that also fails on the base branch is a flake.
- **No test reaches this change** (or **No test reaches:** named files). The diff touches code no test file imports, even after the package fallback. In enforce mode the full suite runs for it.
- **Full run kept:** a lockfile, CI config, or test config changed, so everything runs.

In shadow mode the comment also shows the test time the skipped files took, from the JUnit timings. Each comment ends with a record digest, the sha256 of the selection record saved as `agentmd-select-record.json` in the runner temp dir, and carries a one-line machine-readable copy of the record so the app can meter savings without any call from the runner.

## Run only the selection (enforce mode)

When two weeks of shadow comments show parity holding, the app opens a second pull request that switches the step to enforce mode and passes the selection to your test command:

```yaml
  - uses: runonly/runonly@v1
    id: select
    with:
      mode: enforce
  - if: steps.select.outputs.skip != 'true'
    run: npm test -- ${{ steps.select.outputs.args }}
```

`args` is the selected test files, or empty when everything must run (a global file changed, or a changed code file that no test reaches, which runs the full suite to be safe). A changed file inside a workspace package that no test imports runs that package's whole test set first, the way turbo or nx would; only a file with no package, or a package with no tests, forces the full suite. `skip` is `true` only when no code changed. A failure in the action never fails your job: no outputs means a full run.

In enforce mode the comment shows what ran, what was skipped, and the test time; the time saved is measured against the shadow-mode baseline on your dashboard. Outputs, for teams that wire it by hand: `mode` (select, full, none), `count`, `total`, `files`, `args`, `skip`. vitest, jest, pytest and `node --test` all take a file list; `npm test` needs the `--`.

## What forces a full run

Changes to lockfiles, `package.json`, `pyproject.toml`, tsconfig, vitest/jest config, workflow files, Dockerfiles, turbo/nx config, eslint config, or `.env` files. Any changed file the graph cannot place also forces a full run.

## Supported today

JavaScript and TypeScript (workspaces via package names, `@/` and `~/` aliases, baseUrl-style `src/` imports), Python (packages and `from pkg import sub`; any directory with `pyproject.toml`, `setup.py` or `setup.cfg` is an import root, so `python_modules/<pkg>/<pkg>` layouts resolve) and Go (package-level: a `_test.go` file runs when its package or any package it imports changed; `go.mod`, `go.sum`, `go.work` force a full run). JS/TS/Python selection is file-level: a test file runs whole or not at all.

## Price

Shadow mode is free. Public repos are free. Private repos pay 25% of the runner minutes the selection saves, measured from your own JUnit timings.
