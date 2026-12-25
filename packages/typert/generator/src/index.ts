/**
 * Public Typert analyzer, source-query types, models, and artifact emitters.
 * Source projections borrow compiler objects during synchronous reads;
 * snapshots are compiler-independent. Build plugins live in `./tsdown`.
 * @module @deepseek-ai/dsh-typert-generator
 */

export { WorkspaceAnalyzer, WorkspaceCaches, TypertAnalysisError } from './compiler/analyzer.ts'
export { literalDeclaration, readSourceLiterals } from './literals.ts'
export type * from './source/model.ts'
export type { SourceAccess } from './source/access.ts'
export type { SourceCall, SourceCallSite, SourceContext, SourceFace, SourceInitializerSite,
  SourceProjection, SourceRoot, SourceSnapshot } from './source/analysis.ts'
export type { AnalysisMode, DiscoveredTypertPackage, WorkspaceAnalyzerOptions } from './compiler/analyzer.ts'
export { FaceModelEmitter, TypertEmitError } from './emit/emitter.ts'
export type { ModelEmitResult } from './emit/emitter.ts'
export * from './cordis-catalog.ts'
export { TypeGraphRenderer, TypeGraphRenderError } from './model/renderer.ts'
export { findWorkspaceRoot, WorkspaceTypertGenerator } from './workspace.ts'
export type { SourceRemote, SourceRemotes, WorkspaceEmitResult, WorkspaceSources, WorkspaceTypertGeneratorOptions } from './workspace.ts'
export { writePackageArtifacts, writeWorkspaceArtifacts } from './emit/artifact-files.ts'
export type * from './model/model.ts'
