import { resolve } from 'node:path'
import { readSourceLiterals, TypertAnalysisError } from '@deepseek-ai/dsh-typert-generator'
import { buildAssemblyRecipe, readAssemblyLoader, readBundleDefinition, type AssemblyRecipe } from './assembly.ts'

function literalNames(value: unknown, where: string): string[] {
  if (!Array.isArray(value) || !value.every((name: unknown) => typeof name === 'string')) {
    throw new TypertAnalysisError(`${where}: expected a literal bundle list`)
  }
  return value
}

/**
 * Read the analyzed checkout's shipped profile templates and optional bundles without executing it.
 * @param root - analyzed checkout.
 * @param packages - its workspace inventory, keyed by package name.
 * @returns the structural recipe for this checkout's Loader.
 */
export function readOfficialAssembly(root: string, packages: ReadonlyMap<string, { readonly directory: string }>): AssemblyRecipe {
  const values = readSourceLiterals(resolve(root, 'packages/util/official-bundles/src/bundles.ts'), ['PROFILE_TEMPLATES', 'OPTIONAL_BUNDLES'])
  const templates = values.PROFILE_TEMPLATES
  if (!templates || typeof templates !== 'object' || Array.isArray(templates)) throw new TypertAnalysisError('PROFILE_TEMPLATES must be a literal record')
  const profiles = Object.entries(templates).map(([name, item]: [string, unknown]) => {
    if (!item || typeof item !== 'object' || !('bundles' in item)) throw new TypertAnalysisError(`${name}: no bundle list`)
    return { name, bundles: literalNames(item.bundles, name), layers: [] }
  })
  const optional = literalNames(values.OPTIONAL_BUNDLES, 'OPTIONAL_BUNDLES')
  const names = new Set([...profiles.flatMap(profile => profile.bundles), ...optional])
  const bundles = [...names].map((name) => {
    const pkg = packages.get(name)
    if (pkg === undefined) throw new TypertAnalysisError(`No workspace package ${name}`)
    return readBundleDefinition(pkg.directory)
  })
  return buildAssemblyRecipe({ loader: readAssemblyLoader(resolve(root, 'vendor/include')), profiles, bundles, optional })
}
