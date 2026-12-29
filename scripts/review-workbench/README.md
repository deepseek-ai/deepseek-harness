---
description: "Review one PR or move through a stack using a self-contained HTML diff."
---

# Review workbench

English | [中文](README.zh.md)

## Summary

Open one PR at a time, filter its patches by file group or interface, and jump from a declaration to its source. The viewer uses a high-contrast light theme. The report uses Git objects and syntax analysis and sends no code to a model.

## Generate a report

Run `pnpm install` at the repository root and sign in with `gh auth login`. Replace the example number with a PR number. Open the resulting `review-123.html` locally.

```sh
pnpm review 123 --fetch
pnpm review 123 --fetch --reviewers reviewers.json
pnpm review 123 --with-stack --fetch -o review-123.html
pnpm review --stack 456 --fetch
pnpm review 123 --base origin/master --head HEAD
```

A PR number loads only that PR. The explicit `--single` flag has the same effect. Add `--with-stack` to analyze all layers and open the requested member. Use `--stack` with a stack number to start at the bottom. Stack discovery can scan many GitHub pages. Each layer uses its own merge base.

Use `--repo PATH` for another clone or a bare repository, `--worktree PATH` for a linked checkout, and `--github OWNER/REPO` to specify the GitHub repository. Only `--fetch` downloads missing commits from a matching origin. Local edits and the index never enter the diff. With `--base` and `--head`, the PR number is a label. An offline comparison needs no remote. Set `--github` to include GitHub links.

## Read the evidence

For local filtering, download and extract the **workbench-reviewers** artifact from the matching Actions run. Pass its `reviewers.json` to `--reviewers`. The file contains pairs such as `[["src/a.ts", ["alice", "bob"]], ["docs/a.md", []]]`. Include every changed path in the selected PRs exactly once, including both sides of renames. Without this option the local viewer omits the reviewer filter.

Choose a GitHub login under **Reviewer** to see that person's files. The file tree, file groups, search, and previous and next links follow the selection. Choose **Unassigned** for files with no listed reviewer, or **All files** to clear the filter. Switching PRs or opening a whole-PR analysis also clears it. In the script-free preview, choose a reviewer above the **Entire PR** tabs.

One file can appear for several reviewers. A rename uses both paths. The report omits the PR author when known. The selection changes only which patches you see. The HTML still contains the full diff, and the viewer neither requests reviews nor affects approval or merge requirements.

The sidebar hides empty file groups by default. Select **Show empty groups** to see them. **Public API** and **Test titles** show the declarations or titles for every matching file. The file tree follows your reading position. Select a file to jump to it, or use the up and down arrows to move between files in tree order.

Within each file group and reviewer selection, the viewer shows one example of each repeated edit. Added and removed lines must match in order, including change boundaries. Surrounding context can differ. Select a path in the tree to reveal its patch, or use the duplicate checkbox to show all copies. Counts include collapsed files.

A chain of folders with one visible subfolder per level shares a row such as `packages/client`. A file keeps its own row even when it is the only child. Use the folder controls to expand or collapse the tree without hiding changes in the reading pane.

**Config & tooling** includes workspace manifests and build scripts. **Locale** includes language JSON files and TypeScript dictionary modules such as `locales.ts`. Their public exports still appear under **Public API**. **Media** groups images, audio, video and fonts. Test fixtures stay under **Tests**, including fixture manifests and media.

The viewer renders SVG images from the Git revisions. Modified images show both sides. Expand **SVG source diff** to inspect the markup. The HTML embeds each distinct image once and loads no external image resources.

**Tests** includes test drivers, replay setup and initial workspace files. **Expected output** includes recorded sessions, snapshot manifests and expected results. For example, a `*.expected.e2e.ts` test and its expected text appear in separate groups.

File groups assign one role per path. Interface filters can overlap. **Public API** follows explicit TypeScript declarations, destructured bindings and local re-exports. Generated Typert exports link to the package entry point. In the interactive viewer, **View diff** opens the patch. In the static preview, **View context** expands a nearby excerpt. Check inferred types and runtime compatibility separately.

The **Public API** view shows shared lines once. A minus sign marks a removed line and a plus sign marks an added line. Darker shading highlights changed words in single-line replacements. Source links use the original Git line numbers. The viewer shows added or removed declarations in full. When additions and deletions total more than 256 lines, it shows both signatures in full. It skips word highlighting for pairs over 4,096 characters or 256 word edits.

**Tool schemas** compares the catalog, recorded tools, shared references and native operations. Source links identify candidates. The generator does not run plugins, migrations or tests. Repeated edits and literal test titles are syntax matches.

**Persistence** shows added and removed properties once per matching pair of named Session objects. A property marked **Unchanged** has the same definition on both sides and changes on another object. Expand an event to inspect each field path and the inventory diff. Other changes, including unmatched union variants, appear directly under the affected root. A recorded decision links to the acknowledgement that matches the root and resulting digest.

An **Incomplete analysis** banner identifies affected sections. Inspect the full patch when a source cannot be mapped. A zero means no matches in the inputs examined. Binary files show metadata only.

Git output over 256 MiB per command stops generation. A revision over 4,096 source files or 32 MiB of compiler inputs skips source analysis on both sides. Substitutions skip pairs over 4,096 characters or 256 token edits. The report flags these skips and non-UTF-8 input. For network calls from Node, `REVIEW_NETWORK_TIMEOUT_MS` defaults to 120000.

## Run from GitHub Actions

GitHub refreshes the report when you open, reopen, push to or retarget a PR. A rebase or force push produces one report for the new head. Drafts and individual stack layers are eligible. Title and description edits do not publish a report. Publication is advisory.

Automatic runs start when the PR head includes the merge of #10803. Rebase older branches to opt in. Existing PRs receive no backfill. Set the repository variable `REVIEW_WORKBENCH_MODE` to `off` to pause automatic runs. Leave it unset or set it to `report` to enable them.

[GitHub skips ordinary PR workflows on merge conflicts](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#pull_request). This pilot also leaves fork and Dependabot PRs for manual publication because GitHub can restrict the PR token to read-only access. Other same-repository bots follow the normal eligibility check.

For these PRs, failed uploads or paused automation, open **Actions → Review workbench → Run workflow** on the default branch and enter one open PR number. The PR head must contain the generator. Review the proposed generator and its dependencies before dispatching a manual run.

```sh
gh workflow run review-workbench.yml -f pull_number=123
```

By default, a separate job uses a GitHub App token with read access to the contents of `deepseek-harness-check` to load its current review areas. It matches all changed paths to explicitly named reviewers, without applying approval exemptions or including wildcard suggestions. The job shares only the paths and matching GitHub logins in a one-day Actions artifact. If lookup fails, the workflow reports the failure and attempts to publish the full comparison without reviewer filters.

The [workflow](../../.github/workflows/review-workbench.yml) runs the generator from the exact PR head with read-only permissions. Each comparison covers one PR. If the generator is missing from an eligible head, generation fails. Review changes to the generator before relying on the report. The resulting report reflects the PR author's code.

Open the Actions run summary to see the report link after verification. The generation summary shows the changed file count, HTML size in bytes, generation time and number of analysis notices. Generation time excludes checkout, installation and publication.

A separate runner uses the default-branch publisher to check the PR head, base branch name, merge base and diff totals. Manual and automatic writes queue per PR. An unrelated advance of the base branch is allowed when all four still match. The publisher checks the artifact ID, associated commit and exact HTML on read-back. These checks do not establish the accuracy of the analysis. The workflow requests one day of retention for its intermediate Actions artifact.

A partial analysis publishes with a warning and fails the run. A closed PR, changed comparison or invalid preview detected before writing prevents upload. After a write failure, check the PR before retrying. The workflow does not block merging.

## Publish from the CLI

```sh
pnpm review 123 --fetch --publish
```

With PR write access, `--publish` updates the authenticated account’s `review-workbench` artifact by name, including on a closed or merged PR. The CLI also saves the local file. It refuses inconsistent comparisons. After a successful upload with analysis notices it prints the URL and exits nonzero. Check the PR before retrying. Uploads from different accounts may appear separately. [GitHub artifact API](https://docs.github.com/en/rest/pulls/artifacts)

Follow [GitHub’s instructions](https://docs.github.com/en/pull-requests/how-tos/review-pull-requests/adding-artifacts-to-a-pull-request) to enable **Feature preview → Pull Request Artifacts**. Reload the PR and open **Artifacts → review-workbench → Preview**. Only preview HTML you trust. The uploaded document contains an inline script for search and navigation, plus static markup for viewers that disable scripts.

## Test the viewer

```sh
pnpm exec vitest run scripts/review-workbench
pnpm --filter @deepseek-ai/dsh-review-workbench exec playwright install chromium
pnpm --filter @deepseek-ai/dsh-review-workbench run test:browser
```

The tests use temporary repositories and synthetic GitHub responses. The HTML includes the license for its Lucide icons. This private workspace is repository tooling and has its own version outside the DSH release series.
