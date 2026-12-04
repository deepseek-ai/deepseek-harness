/**
 * Types shared by the adaptive chooser's Host and Client faces.
 * @module @deepseek-ai/dsh-host-directory-picker-auto/types
 */

/**
 * Interaction shape the adaptive chooser can resolve to: the keys of the
 * Host-side `DirectoryPickerCapabilities` map.
 */
export type DirectoryPickerKind = 'native' | 'browse'
