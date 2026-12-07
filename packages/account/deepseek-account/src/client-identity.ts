/** Client platform and version headers for DeepSeek account requests. */

/**
 * Identify a native Desktop client. Non-Desktop callers add their own default.
 * @param platform - operating system supplied by the Desktop composition; null for other compositions.
 * @returns the native client platform header, or an empty record outside Desktop.
 */
export function desktopClientHeaders(platform: 'darwin' | 'win32' | null): Record<string, string> {
  if (platform === null) return {}
  return { 'x-client-platform': platform === 'win32' ? 'desktop-win' : 'desktop-mac' }
}

/**
 * Build the platform and version headers shared by Platform and account token requests.
 * @param platform - operating system supplied by the Desktop composition; null reports web.
 * @param version - version of the caller issuing the request.
 * @returns the two client identity headers.
 */
export function clientIdentityHeaders(platform: 'darwin' | 'win32' | null, version: string): Record<string, string> {
  return { 'x-client-platform': 'web', ...desktopClientHeaders(platform), 'x-client-version': version }
}
