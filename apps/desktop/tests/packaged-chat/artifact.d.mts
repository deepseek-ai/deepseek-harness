export function isWindowsInstaller(name: string): boolean

export function selectArtifact<T extends { name: string; expired?: boolean }>(options: {
  platform: string
  run: string
  attempt: string
  workflow: string
  artifacts: T[]
}): T

export function downloadPackage(
  run: string,
  attempt: string,
  directory: string,
  stage: (name: string) => void,
): Promise<string>
