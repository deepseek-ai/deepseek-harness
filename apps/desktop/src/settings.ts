/** Startup policy for optional Electron shell preferences, independent of the Host. */
import { DesktopSettingsFile, type DesktopUpdatePreferences } from './settings-file.ts'

/** Startup preferences for the Linux tray and optional test-auth popup. */
export interface DesktopSettings {
  readonly linuxTrayEnabled: boolean
  readonly updates: Pick<DesktopUpdatePreferences, 'allowTestAuthPopupWindow'>
}

/**
 * Initialize the shared document explicitly at startup, then resolve shell preferences independently.
 * @param userData - Electron userData, independent of DSH_HOME.
 * @returns Resolved startup preferences. The Linux tray defaults on and the test-auth popup defaults off.
 */
export async function readDesktopSettings(userData: string): Promise<DesktopSettings> {
  const file = new DesktopSettingsFile(userData)
  const result = await file.initialize()
  const preference = result.kind === 'ready' ? result.fields.allowTestAuthPopupWindow : undefined
  const tray = result.kind === 'ready' ? result.fields.linuxTrayEnabled : undefined
  if (tray?.kind === 'invalid') {
    try { console.warn(`desktop settings: ${file.path}: linuxTrayEnabled must be a boolean`) } catch (_logError) {
      // An unavailable diagnostic stream must not block startup or discard other preferences.
    }
  }
  const linuxTrayEnabled = tray?.kind === 'valid' ? tray.value : true
  if (preference?.kind === 'valid') return { linuxTrayEnabled, updates: { allowTestAuthPopupWindow: preference.value } }
  const error = result.kind === 'error' ? result.error : preference?.kind === 'invalid' ? preference.error : undefined
  if (error) {
    try { console.warn(`desktop settings: ${file.path}: using defaults because settings could not be loaded`, error) } catch (_logError) {
      // Optional popup settings remain disabled even when diagnostic output is unavailable.
    }
  }
  return { linuxTrayEnabled, updates: { allowTestAuthPopupWindow: false } }
}
