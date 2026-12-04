/**
 * Boot-time advertisement contract between the adaptive chooser's Host face,
 * which resolves the backend, and its browser face, which selects the surface
 * Factory. The value travels as a structured index-injection global, so it
 * must stay JSON-serializable.
 * @module @deepseek-ai/dsh-host-directory-picker-auto/advertisement
 */

import type { DirectoryPickerKind } from './types.ts'

/**
 * Page-global property carrying the advertisement. `__DSH_DIRECTORY_PICKER__`
 * already names the desktop preload's directory-picker bridge and must not be
 * reused here.
 */
export const DIRECTORY_PICKER_BACKEND_KEY = '__DSH_DIRECTORY_PICKER_BACKEND__'

/** Value assigned to {@link DIRECTORY_PICKER_BACKEND_KEY} for every rendered page. */
export interface DirectoryPickerAdvertisement {
  /** The single interaction the Host mounted this boot. */
  readonly kind: DirectoryPickerKind
}
