# CI results action

This action uploads what one CI job recorded about its tests, coverage, benchmarks, and gates as one JSON file. GitHub keeps the artifact for 7 days, so a consumer that needs history copies it within that time.

## Usage

Set the directory for the whole workflow and make the action the last step of each job whose results should be kept. The advisory upload cannot change the job's result.

```yaml
env:
  # Resolved against RUNNER_TEMP by scripts/ci-results/results.mjs.
  DSH_CI_RESULTS_DIR: ci-results

jobs:
  unit:
    steps:
      - uses: actions/checkout@v7.0.1
      - run: pnpm run test
      - name: Upload CI results
        if: ${{ !cancelled() }}
        continue-on-error: true
        uses: ./.github/actions/ci-results
        with:
          job-index: ${{ strategy.job-index || 0 }}
```

The artifact is named `ci-results-<run attempt>-<job id>-<job index>`. Reusable workflows share the artifact names of the run that calls them, so recording jobs need distinct ids. `scripts/ci-workflow.spec.ts` checks the step, the variable, and the ids.

In GitHub Actions, `DSH_CI_RESULTS_DIR` must resolve inside `RUNNER_TEMP`; a path outside it disables recording with a warning. To inspect the documents locally, set `DSH_CI_RESULTS_DIR` to an absolute path outside the checkout and run any of the commands below. The directory then holds the documents before packing, with every case.

## Producers

Each producer writes one document per process, so a benchmark phase that runs again keeps the document of its failed attempt; `startedAt` orders them. While `DSH_CI_RESULTS_DIR` is unset they write nothing, and a failed write prints a warning without changing the exit code.

| `kind` | Written by | Covers |
| --- | --- | --- |
| `vitest` | [vitest-reporter.ts](../../../scripts/ci-results/vitest-reporter.ts), added by the root Vitest configurations | Every Vitest suite, named by `scope`, including benchmarks |
| `coverage` | [coverage-uncovered-locations.cjs](../../../scripts/coverage-uncovered-locations.cjs), Vitest's coverage reporter | Merged coverage totals and gaps |

All result producers live under `scripts/ci-results/`: `results.mjs` writes documents and resolves the directory, `vitest-reporter.ts`, `node-reporter.mjs`, `node-test.mjs`, and `run-pytest.py` collect cases, and `pack.mjs` prepares the uploaded file.
| `pytest` | [run-pytest.py](../../../scripts/ci-results/run-pytest.py), which also runs `unittest` cases | The Python SDK and the review-ownership tests |
| `node-test` | [node-test.mjs](../../../scripts/ci-results/node-test.mjs) with its [node-reporter.mjs](../../../scripts/ci-results/node-reporter.mjs) with its reporter | `node --test` files, such as the native addon's tests on each Node version |
| `gate` | [run-gates.ts](../../../scripts/run-gates.ts) | Every check of one gate run, such as lint, static checks, type checks, and builds, as one case each. `scope` names the run. |

## File format

The file holds `schemaVersion` (`1`), `repository`, `workflow`, `runId`, `runAttempt`, `job`, `jobIndex`, `headSha`, `ref`, `runner.os`, `runner.arch`, `createdAt`, and `documents`. For a pull request, `headSha` is the merge commit that GitHub tested.

Every document has `kind`, `startedAt`, `updatedAt`, and `outcome`. `outcome` is `passed` or `failed`; `interrupted` for a cancelled Vitest run; and `started` for a process that ended before it could report. A `started` gate document holds the gates that had settled.

| Documents | Further fields |
| --- | --- |
| `vitest`, `pytest`, `node-test`, `gate` | `counts`, and `tests` with `file`, `name`, `line`, `column`, `status`, `durationMs`, and `retryCount`. Lines and columns start at one. A field that the runner does not report is `null`. Code that fails outside any case adds a failed case: `(file)` for a file that cannot load, and `<suite> > (suite)` for a Vitest suite hook. |
| `vitest` | `scope`, `unhandledErrors`, and `measurements` on a benchmark case: the values and budgets it recorded, including a case that then failed its budget. For `it.fails` and `test.fails`, `retryCount` is `null` because an expected failure does not establish a recovery. A case with `retryCount > 0` can include `firstFailure` when Vitest retained the first error. The summary contains `errorType` and, when known, `assertion`, a repository-relative `file` with `line`, and optionally `column`. For timeouts, `assertion` distinguishes `testTimeout` from `hookTimeout`. The summary omits error messages, arguments and stacks. |
| `pytest` | `exitCode`. |
| `node-test` | `node`, the Node version. |
| `coverage` | `totals`, `thresholds`, the `files` with gaps, the `violations` of a threshold, and up to 1,000 `uncovered.locations` with a `truncated` flag. |
| `gate` | `scope`. Each case is named by its gate id and has no file or line, because it records which check failed and not where. `attempts` lists every run of the gate with `startedAt`, `status`, `exitCode`, `signalCode`, `aborted`, `durationMs`, and `output` with bytes and lines per stream. A gate that did not run, or that another failure aborted, is `skipped`. |

## What packing removes

[pack.mjs](../../../scripts/ci-results/pack.mjs) is the only step that prepares the file, and it keeps every case of every document:

- Cases keep their `counts` summary and their complete `tests` list, including passed cases.
- Case names lose terminal control characters and the paths of the checkout, the temporary directories, and the home directory, and end after 512 characters.
- A document that cannot be parsed is skipped with a warning naming only the file, and the other documents are still packed. Only regular files are read: a symbolic link is skipped, and a symbolic link in place of the packed directory or output file refuses the upload.

Documents never contain console output, assertion messages, stack traces, or environment values.

## Reading the results

Absent results are unknown, not a pass. That applies to a missing artifact, a document with outcome `started`, and a coverage job without a `coverage` document, which means that the merge ended before it produced a report. A job that is cancelled, including by its timeout, uploads nothing.
