# Run a packaged Desktop conversation smoke test

English | [中文](README.zh.md)

Use a disposable graphical user account on Windows x64, Linux x64, or macOS arm64. The Windows test runs the per-user installer, which can update an existing installation and its registry entries. The application can register protocol handlers and create its default workspace under Documents. Discard the test account or VM after use.

Install repository dependencies and build workspace packages with `pnpm install --frozen-lockfile` and `pnpm run build:artifacts`. Authenticate the GitHub CLI with read access to the repository's Actions artifacts. On Linux, enable an XDG Documents directory (`xdg-user-dir DOCUMENTS` must return a directory distinct from the home directory) and supply a graphical display. A virtual display works:

```sh
xvfb-run -a pnpm --dir apps/desktop test:packaged-chat --run <linux-package-run-id> --attempt <build-attempt>
```

On Windows and macOS, run the same command starting with `pnpm`. Specify the run for that machine's OS and the attempt that **built** the package. Rerunning only its upload job retains the original package attempt in the artifact name.

The command checks the workflow, selects one unexpired installer artifact, verifies its SHA-256 digest and launches it with a fresh profile. It submits a unique prompt through the new-session composer. Success requires a matching user message in the loopback mock's request, an exact match for the complete expected response in the assistant message body with at least one line visible in the submitting window, completed streaming and an editable composer. The command prints the selected artifact ID and exits nonzero on failure.

The [test entry](./smoke.mjs) starts the repository’s [mock model server](../../../../packages/test-support/llm-mock-server/README.md) on loopback and passes its endpoint to the application. Use `--output-dir <directory>` to select an evidence root, which defaults to the OS temporary directory. Each invocation creates a separate directory with a `report.json` recording the platform, package run and attempt, elapsed milliseconds per phase, outcome and failed stage. On success or failure, an available window is captured as `window.png` in the same directory before cleanup.

In Actions, manually run [Manual packaged Desktop smoke](../../../../.github/workflows/desktop-package-smoke.yml), choose a platform and enter the packaging run and attempt. The job summary links to the evidence artifact, retained for seven days. When no window image was captured, the workflow takes a screenshot of a labeled diagnostics page and saves it as `diagnostic.png`. Local evidence directories remain until removed by the operator or OS.
