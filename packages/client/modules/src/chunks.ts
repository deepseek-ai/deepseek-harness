/**
 * Defines package-local chunk names shared by the build, Host routes, loader, publication checks and image
 * packer. All must accept the same filenames.
 * @see [What the browser loads](../README.md#what-the-browser-loads)
 * @module @deepseek-ai/dsh-client-modules/src/chunks
 */

/** File name of one package-local chunk emitted beside a package's Client entry: `client.<name>.js`. */
export const CLIENT_CHUNK_FILE = /^client\.[A-Za-z0-9][A-Za-z0-9._-]*\.js$/
