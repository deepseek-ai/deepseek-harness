/** Built and source CLI tests using the scripted model's direct shell calls. */
import { fileURLToPath } from 'node:url'

/** Native tool registry for model scripts and Auto review. */
export const nativePatch = fileURLToPath(new URL('../../../../../config/examples/native.patch.yml', import.meta.url))
/** Loader patch declaring the test model. */
export const headlessOverlayPath = fileURLToPath(new URL('./headless-profile.patch.yml', import.meta.url))
/** CLI arguments that mount the model and expose the shell tool it calls. */
export const mockHeadlessArgs = ['--patch', nativePatch, '--patch', headlessOverlayPath] as const
