---
description: "Review one PR or move through a stack using a self-contained HTML diff."
---

# Review workbench

English | [中文](README.zh.md)

## Summary

Open one PR at a time, filter its patches by file group or interface, and jump from a declaration to its source. The report uses Git objects and syntax analysis. It sends no code to a model.

## Generate a report

Run `pnpm install` at the repository root and sign in with `gh auth login`. Replace the example number with a PR number. Open the resulting `review-123.html` locally.

```sh
pnpm review 123 --fetch
pnpm review 123 --single --fetch -o review-123.html
pnpm review --stack 456 --fetch
pnpm review 123 --base origin/master --head HEAD
```

A member PR opens its stack at that layer. Use `--single` for only that PR. Stack lookup by number can scan many pages. Each comparison starts at its own merge base. With `--base` and `--head`, the number serves as a label and the command works offline.

Use `--repo PATH` for another clone or a bare repository, `--worktree PATH` for a linked checkout, and `--github OWNER/REPO` to specify the GitHub repository. Only `--fetch` downloads missing commits from a matching origin. Local edits and the index never enter the diff.

## Read the evidence

File groups assign one role per path. Interface filters can overlap. **Public API** follows explicit TypeScript declarations and local re-exports. Generated Typert exports link to the package source entry. **View diff** opens the original patch. Inferred types and runtime compatibility still require review.

**Tool schemas** compares the catalog, recorded tools, shared references and native operations. **Persistence** follows changed Session inventory nodes and matches decisions by root and digest. Source links identify candidates. The generator does not run plugins, migrations or tests. Repeated edits and literal test titles are syntax matches.

An **Incomplete analysis** banner identifies affected sections. Inspect the full patch when a source cannot be mapped. A zero means no matches in the inputs examined. Binary files show metadata only.

## Publish from the CLI

```sh
pnpm review 123 --fetch --publish
```

With PR write access, this updates your own `review-workbench` artifact on the specified PR. It verifies both revisions, the associated head and the uploaded HTML. A mismatch in Git totals prevents upload. The local file remains available on failure. Check the PR before retrying an unconfirmed write.

Each reviewer can enable **Feature preview → Pull Request Artifacts** from their GitHub profile menu. Reload the PR and open **Artifacts → review-workbench → Preview**. Preview HTML only from sources you trust. GitHub shows a script-free report. The local file also supports search and direct navigation.

## Test the viewer

```sh
pnpm exec vitest run scripts/review-workbench
pnpm --filter @deepseek-ai/dsh-review-workbench exec playwright install chromium
pnpm --filter @deepseek-ai/dsh-review-workbench run test:browser
```

The tests use temporary repositories and synthetic GitHub responses. The HTML includes the license for its Lucide icons.
