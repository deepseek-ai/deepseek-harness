/**
 * Locate the directory that receives result documents.
 * @returns the absolute directory, or undefined while DSH_CI_RESULTS_DIR is unset or, in GitHub Actions,
 * resolves outside RUNNER_TEMP.
 */
export function resultsDirectory(): string | undefined

/**
 * Convert an absolute path for a result document.
 * @param file - absolute file path.
 * @returns the repository-relative POSIX path, or null for a file outside the checkout.
 */
export function repositoryFile(file: string): string | null

/**
 * Open one result document. It holds outcome `started` until the returned function replaces it, so a killed
 * process stays visible. A producer may replace it repeatedly while it runs.
 * @param kind - producer of the document, such as `vitest`; it also starts the file name.
 * @param identity - fields that identify the run and are present from the start.
 * @returns a function that writes the document's current fields and never throws, or undefined while recording is off or the
 * directory cannot be written.
 */
export function openResults(kind: string, identity?: object): ((build: () => object) => void) | undefined
