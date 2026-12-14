/**
 * Releases a provider installs on an execution host before its daemon starts, with the checksum of each build. Base
 * URLs of mirrors and registries belong to provider configuration; an artifact names only the path below such a base.
 */

/**
 * A file in the official Node distribution, below `<base>/v<version>/`. Its path follows from the release version and
 * the build target: `node-v<version>-<target>.tar.gz` for an archive, `<target>/node.exe` for an executable.
 */
type NodeDistributionArtifact =
  | {
    readonly source: 'node-distribution'
    readonly format: 'tar.gz'
    /** Lowercase hexadecimal SHA-256 of the archive, from the release's `SHASUMS256.txt`. */
    readonly sha256: string
    /** Executable path below the archive's `node-v<version>-<target>` directory. */
    readonly member: string
  }
  | {
    readonly source: 'node-distribution'
    readonly format: 'executable'
    /** Lowercase hexadecimal SHA-256 of the executable, from the release's `SHASUMS256.txt`. */
    readonly sha256: string
  }

/** A package tarball in an npm registry, at `<base>/<package>/-/<unscoped name>-<version>.tgz`. */
export interface NpmPackageArtifact {
  readonly source: 'npm'
  /** Package name, including its scope. */
  readonly package: string
  readonly format: 'tar.gz'
  /** SRI `sha512-` integrity of the tarball. */
  readonly integrity: string
  /** Executable path inside the tarball. */
  readonly member: string
  /** Lowercase hexadecimal SHA-256 of the executable, for the extracted member and for an executable supplied offline. */
  readonly executableSha256: string
}

/** Artifact kind of each release name. */
interface ArtifactByRelease {
  readonly node: NodeDistributionArtifact
  readonly ripgrep: NpmPackageArtifact
}

/** The artifact one target of a release installs. */
interface BootstrapBuild<A> {
  /** Node distribution suffix for Node, such as `linux-x64-musl`; Node's `<process.platform>-<process.arch>` for ripgrep. */
  readonly target: string
  readonly artifact: A
}

/** One pinned release and the targets it has a build for. */
export interface BootstrapRelease<N extends keyof ArtifactByRelease> {
  readonly name: N
  /** Exact version, which installed paths carry. For ripgrep it is the version of the `@vscode/ripgrep-<target>` packages. */
  readonly version: string
  readonly builds: readonly BootstrapBuild<ArtifactByRelease[N]>[]
}

const nodeVersion = '24.22.3'
const nodeArchive = (target: string, sha256: string): BootstrapBuild<NodeDistributionArtifact> =>
  ({ target, artifact: { source: 'node-distribution', format: 'tar.gz', sha256, member: 'bin/node' } })
const nodeExecutable = (target: string, sha256: string): BootstrapBuild<NodeDistributionArtifact> =>
  ({ target, artifact: { source: 'node-distribution', format: 'executable', sha256 } })

const ripgrepVersion = '1.18.0'
const ripgrepPackage = (target: string, integrity: string, executableSha256: string): BootstrapBuild<NpmPackageArtifact> => ({
  target,
  artifact: { source: 'npm', package: `@vscode/ripgrep-${target}`, format: 'tar.gz', integrity, member: 'package/bin/rg', executableSha256 },
})

/**
 * The Node release a provider installs unless its configuration names another version, and the ripgrep release of the
 * packaged `@vscode/ripgrep` that local `glob` and `grep` run. The ripgrep release lists only its Linux and macOS
 * targets.
 */
export const BOOTSTRAP_RELEASES: readonly [node: BootstrapRelease<'node'>, ripgrep: BootstrapRelease<'ripgrep'>] = [
  {
    name: 'node',
    version: nodeVersion,
    builds: [
      nodeArchive('darwin-arm64', 'ff6e17d4874b76d272212b908cc020d6e815fba5a6c7eaaa06add725840307fd'),
      nodeArchive('darwin-x64', '977614af0504c81045e7fd85596dbca0e5f951b96681516dadafedcca8c447f7'),
      nodeArchive('linux-arm64', '261af2af250dfd7e9f25cf151d1b2713a0adf8f10a9ad116c4947f68627affe8'),
      nodeArchive('linux-ppc64le', 'ba4b26ade1f7b3f5ba6756856815de58e353746004e7e46cc838243a6cbf3299'),
      nodeArchive('linux-s390x', 'd8f84397c1478c0ed0c1b29343626ed0f5f1a0985df0c5975c30f0c03836631f'),
      nodeArchive('linux-x64-musl', '5499b663f62c72093715da98f4aea6f83427ad8bab9cf9c75f0924e0e456ce14'),
      nodeArchive('linux-x64', '061ec3e3062115705b56b51fa9cc330ab50d34b6969387d4e4b1a50c6809acc2'),
      nodeExecutable('win-arm64', '172e320db179ce416fc012b96b9917dacfb442beb081de57c4deaed7b5a24644'),
      nodeExecutable('win-x64', '86fc4785327db5f5c7558dc6156c543b433c313e813a222e088086222ab4afa6'),
    ],
  },
  {
    name: 'ripgrep',
    version: ripgrepVersion,
    builds: [
      ripgrepPackage('darwin-arm64', 'sha512-r3ktHSvbFycQNF6sl7sNDPocpsI7J+mEzh1IaZFkY0spm3k2Z9t8hPAeOK7+p0l6p6/swkQC14XWX01low+94Q==',
        '6ef40346bf31fcce79d9614c7745c198542925a0c7d4911e1ffe794c53392ac1'),
      ripgrepPackage('darwin-x64', 'sha512-25b4gWbL138dGuQU244ebCKKc0q05ULBMoFSz9oAEUHNeqK/lOJViDS7DRvbDazzAzSEdan391Znks/R5mkaTQ==',
        'f999495980a5e6f1e7d26461ef5768b4013a62df610ed7d77a8b2de247a5b228'),
      ripgrepPackage('linux-arm', 'sha512-GDAvufNDHu8zqLEmXstalQF0Wh6wQvdsBi/Vg3Yi3CK4a8XoFXqqXVEHEZ9xQz3t0NfoSEc9JbvK9DDS6FxyxQ==',
        '0d8353810445d0606cc3c714601fd6ed0465b03746107ce2bb173499ffc34a67'),
      ripgrepPackage('linux-arm64', 'sha512-lQ/5zTG++U0E3IhVgS4EPTTn/U4okncaRMM5GOFfOYZywS4nuD31GhkHbNYlDk5CuDC68+hYJ0/eQeyCKJDA+g==',
        'e152ea689d6e8420357e592f0d8253b96476c164118ca3e6e13074fa1705ddda'),
      ripgrepPackage('linux-ia32', 'sha512-YWLkSUtFd4Jh5EepIhA9RJSfv3uMAVMo+2rBIGHPBnvgLrZciIs2cDKei1/p6Wc/aCzUoHyMAg2R6tw4ZCBKGg==',
        '47763deda9f135d94176258090162bc2b2faece1bb8b806c5d02be4e9ac43f18'),
      ripgrepPackage('linux-ppc64', 'sha512-quXVY8fwQ8O/lvU1yrSqSl3jlUzysRSb+AfUfCL/tRtphxsKlFvPAejryZ6vg4Bgvn8XL74xb4qMCDmWgYrT5w==',
        '921b000ad16eda974d9dffc1780771c917b540429b7afc4f72d1742d742abbf2'),
      ripgrepPackage('linux-riscv64', 'sha512-f5kBQBrWfQt8Q7OhSORuNDei5dkYagBj3y4jImSUXGMy8B/Ke7SltSRcUtjPv166FAFfHCAmWuZp3+cWnX2/Vw==',
        'c0a0ed0c04224325ea9b9929ef8a7daf5fa2a3a6713d6f466ac0df820c079808'),
      ripgrepPackage('linux-s390x', 'sha512-rTOcJFGGcl2c07RUOWUo4U1ndnemKhY6A9hnMB18uk7jSgJc0d/QLBGWMWpumdtoJtpizn/wIv5mXIisJukusQ==',
        '3932fc118f402eb72cc180d6238ed4d805a375c513613e3ce61320433cc6d760'),
      ripgrepPackage('linux-x64', 'sha512-mQ3bVrUpnD2vs7QT0vX90Lt0cnUq467uFtEktIdsJJmW296RoSULRGqWgzG1AKxyBpNDD6l4ZO4qKf6SgyC23Q==',
        '193906679498de4d939345b937fa24e0e69a03c244bd70c859f5e41232713f21'),
    ],
  },
]
