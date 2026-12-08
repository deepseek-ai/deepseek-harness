/** Pinned default Node release and download sources for providers that install Node on an execution host. */

/** Default exact Node release a provider installs when its configuration names no other version. */
export const NODE_RUNTIME_VERSION = '24.22.3'

/** Distribution suffix to archive SHA-256, or Windows executable SHA-256, from the official manifest of {@link NODE_RUNTIME_VERSION}. */
export const NODE_RUNTIME_SHA256: Readonly<Record<string, string>> = {
  'darwin-arm64': 'ff6e17d4874b76d272212b908cc020d6e815fba5a6c7eaaa06add725840307fd',
  'darwin-x64': '977614af0504c81045e7fd85596dbca0e5f951b96681516dadafedcca8c447f7',
  'linux-arm64': '261af2af250dfd7e9f25cf151d1b2713a0adf8f10a9ad116c4947f68627affe8',
  'linux-ppc64le': 'ba4b26ade1f7b3f5ba6756856815de58e353746004e7e46cc838243a6cbf3299',
  'linux-s390x': 'd8f84397c1478c0ed0c1b29343626ed0f5f1a0985df0c5975c30f0c03836631f',
  'linux-x64-musl': '5499b663f62c72093715da98f4aea6f83427ad8bab9cf9c75f0924e0e456ce14',
  'linux-x64': '061ec3e3062115705b56b51fa9cc330ab50d34b6969387d4e4b1a50c6809acc2',
  'win-arm64': '172e320db179ce416fc012b96b9917dacfb442beb081de57c4deaed7b5a24644',
  'win-x64': '86fc4785327db5f5c7558dc6156c543b433c313e813a222e088086222ab4afa6',
}

/** Default HTTPS bases for Node distributions. The first supplies `SHASUMS256.txt` for releases other than {@link NODE_RUNTIME_VERSION}. */
export const NODE_RUNTIME_SOURCES: [string, ...string[]] = ['https://nodejs.org/dist', 'https://npmmirror.com/mirrors/node']
