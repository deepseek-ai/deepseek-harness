/** Build-output guards for programs without in-memory declarations. */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import ts from 'typescript'
import { expect, it, vi } from 'vitest'
import { findBuildOutputLoads, findUnresolvedWorkspaceImports } from '../src/compiler/build-output-guard.ts'
import { emptyWorkspace, useMemoryWorkspaces } from './type-model-workspace.ts'

vi.mock('node:fs', async (original) => {
  const { memoryFileSystem } = await import('./type-model-workspace.ts')
  return memoryFileSystem(await original<typeof import('node:fs')>())
})
useMemoryWorkspaces()

function analyzedProgram(file: string) {
  const options: ts.CompilerOptions = {
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    noLib: true,
    types: [],
  }
  const host = ts.createCompilerHost(options)
  return { program: ts.createProgram([file], options, host), host }
}

it('finds a loaded build declaration and its source when the virtual set is omitted', () => {
  const root = emptyWorkspace('build-output-guard')
  const pkg = join(root, 'packages/fixture')
  const file = join(pkg, 'lib/types/index.d.ts')
  const source = join(pkg, 'src/index.ts')
  const importer = join(pkg, 'src/consumer.ts')
  const specifier = '../lib/types/index.js'
  mkdirSync(join(pkg, 'lib/types'), { recursive: true })
  mkdirSync(join(pkg, 'src'))
  writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: '@fixture/guard', type: 'module' }))
  writeFileSync(file, 'export interface Entry {}\n')
  writeFileSync(source, 'export interface Entry {}\n')
  writeFileSync(importer, `import '${specifier}'\n`)
  const { program, host } = analyzedProgram(importer)
  // TypeScript normalizes compiler filenames to forward slashes on every platform.
  expect(program.getSourceFiles().map(item => item.fileName)).toEqual([file, importer].map(path => path.replaceAll('\\', '/')))
  const explicit = findBuildOutputLoads(program, root, host, new Set())
  expect(explicit).toEqual([{ file, importers: [{ file: importer, specifier }], source }])
  expect(findBuildOutputLoads(program, root, host)).toEqual(explicit)
})

it('checks a workspace source file for unresolved imports when the virtual set is omitted', () => {
  const root = emptyWorkspace('unresolved-workspace-guard')
  const pkg = join(root, 'packages/fixture')
  const file = join(pkg, 'src/index.ts')
  const specifier = 'external-package'
  mkdirSync(join(pkg, 'src'), { recursive: true })
  writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name: '@fixture/guard', type: 'module' }))
  writeFileSync(file, `import '${specifier}'\n`)
  const { program, host } = analyzedProgram(file)
  expect(program.getSourceFiles().map(item => item.fileName)).toEqual([file.replaceAll('\\', '/')])
  expect(ts.resolveModuleName(specifier, file, program.getCompilerOptions(), host).resolvedModule).toBeUndefined()
  const explicit = findUnresolvedWorkspaceImports(program, root, host, new Set())
  expect(explicit).toEqual([])
  expect(findUnresolvedWorkspaceImports(program, root, host)).toEqual(explicit)
})
