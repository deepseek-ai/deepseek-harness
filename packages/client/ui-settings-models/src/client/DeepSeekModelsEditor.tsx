/**
 * Curated editor for the direct DeepSeek adapter's advisory model catalog.
 * The settings layer replaces `models` as one array, so the parent supplies
 * the effective inherited rows until the first edit materializes a user
 * override; reset removes that override instead of copying defaults into it.
 */

import { useCallback } from 'react'
import type { ReactNode } from 'react'
import { AnimatedRows, IconPlusOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { FoldSection } from './FoldSection.tsx'
import type { en } from './locales.ts'
import { ModelRow } from './ModelRow.tsx'
import { shownFailures, useModelRows } from './useModelRows.ts'
import type { CapacityField, ModelRowOrder } from './useModelRows.ts'
import styles from './ModelsSection.module.css'

/** One catalog entry kept structurally open so hidden or future fields survive an edit. */
export type DeepSeekModelDraft = Record<string, unknown>

/** The catalog fields this editor writes. */
type CatalogField = 'id' | 'name' | 'contextWindow' | 'maxTokens'

/** Accepted capacity spellings: a decimal count with an optional K/M suffix. */
const CAPACITY_PATTERN = /^(\d+(?:\.\d+)?)([km])?$/i

/** Decimal suffix scales — `1M` is 1000K, matching how model capacities are quoted. */
const CAPACITY_SCALE = { k: 1_000, m: 1_000_000 } as const

/**
 * Read a typed capacity, so a user can write `256K` or `1M` instead of counting
 * zeroes. The stored value stays a plain token count.
 * @param text - raw field text.
 * @returns the count; `undefined` when blank (inherit), `NaN` when unreadable
 * (rejected by {@link validateDeepSeekModels} before any write).
 */
export function parseCapacity(text: string): number | undefined {
  const trimmed = text.trim()
  if (trimmed.length === 0) return undefined
  const match = CAPACITY_PATTERN.exec(trimmed)
  if (match === null) return Number.NaN
  const suffix = match[2]?.toLowerCase()
  const scale = suffix === 'k' || suffix === 'm' ? CAPACITY_SCALE[suffix] : 1
  const scaled = Number(match[1]) * scale
  // A decimal multiple is exact in intent but not in binary floating point
  // (2.3 * 1e6 lands a few ULPs high), so an integral intent snaps back.
  const rounded = Math.round(scaled)
  return Math.abs(scaled - rounded) < 1e-6 ? rounded : scaled
}

/**
 * Spell a stored count back in the shortest form that survives a round trip
 * through {@link parseCapacity}; a count that is not a whole number of
 * thousands stays written out.
 * @param value - stored capacity.
 * @returns the field text.
 */
export function formatCapacity(value: number): string {
  if (!Number.isInteger(value) || value <= 0) return String(value)
  if (value % CAPACITY_SCALE.m === 0) return `${String(value / CAPACITY_SCALE.m)}M`
  if (value % CAPACITY_SCALE.k === 0) return `${String(value / CAPACITY_SCALE.k)}K`
  return String(value)
}

/** A capacity field's placeholder: the inherited count spelled short, else the prompt for the field's own unit. */
function capacityPlaceholder(
  field: CapacityField,
  fallback: number | undefined,
  t: (key: keyof typeof en) => string,
): string {
  if (fallback !== undefined) return formatCapacity(fallback)
  if (field === 'contextWindow') return t('contextWindowPlaceholder')
  return t('maxTokensPlaceholder')
}

/** A localized validation failure for one user-owned model array. */
export interface DeepSeekModelsValidationFailure {
  /** Zero-based model position. */
  index: number
  /** Message key owned by the Models settings section. */
  key: 'modelIdRequired' | 'modelIdDuplicate' | 'modelNameInvalid' | 'modelContextInvalid'
  | 'modelMaxTokensInvalid'
}

/** A model row field a validation failure names. */
export type ModelFailureField = 'id' | 'name' | 'contextWindow' | 'maxTokens'

/** One row's failures: each refused field with its message key, in the row's reading order. */
export type ModelRowFailures = ReadonlyMap<ModelFailureField, DeepSeekModelsValidationFailure['key']>

/** Convert a schema-validated catalog value into records without dropping hidden fields. */
export function modelDrafts(value: unknown): DeepSeekModelDraft[] {
  if (!Array.isArray(value)) return []
  return value.map(entry =>
    typeof entry === 'object' && entry !== null && !Array.isArray(entry)
      ? entry as DeepSeekModelDraft
      : {})
}

/**
 * Check every row against the adapter constraints that the serialized schema
 * cannot express, so a card can mark each refused field where it is.
 * @param value - `models` value as drafted.
 * @returns one entry per row, empty for a row the adapter will accept.
 */
export function modelRowFailures(value: unknown): ModelRowFailures[] {
  const seen = new Set<string>()
  return modelDrafts(value).map((model) => {
    const failures = new Map<ModelFailureField, DeepSeekModelsValidationFailure['key']>()
    // Compared trimmed: surrounding whitespace is a paste artifact the adapter
    // would never match, and an untrimmed compare lets `model ` slip past the
    // duplicate check against its own twin.
    const id = model['id']
    const trimmed = typeof id === 'string' ? id.trim() : ''
    if (trimmed.length === 0) failures.set('id', 'modelIdRequired')
    else if (seen.has(trimmed)) failures.set('id', 'modelIdDuplicate')
    else seen.add(trimmed)
    const name = model['name']
    if (name !== undefined && (typeof name !== 'string' || name.length === 0)) failures.set('name', 'modelNameInvalid')
    const contextWindow = model['contextWindow']
    if (contextWindow !== undefined
      && (typeof contextWindow !== 'number' || !Number.isInteger(contextWindow) || contextWindow <= 0)) {
      failures.set('contextWindow', 'modelContextInvalid')
    }
    const maxTokens = model['maxTokens']
    if (maxTokens !== undefined
      && (typeof maxTokens !== 'number' || !Number.isInteger(maxTokens) || maxTokens <= 0)) {
      failures.set('maxTokens', 'modelMaxTokensInvalid')
    }
    return failures
  })
}

/**
 * Validate adapter constraints that the serialized schema cannot express.
 * @param value - user-owned `models` value, or undefined while inherited.
 * @returns the first invalid row, or undefined when the adapter will accept it.
 */
export function validateDeepSeekModels(value: unknown): DeepSeekModelsValidationFailure | undefined {
  if (value === undefined) return undefined
  for (const [index, failures] of modelRowFailures(value).entries()) {
    for (const key of failures.values()) return { index, key }
  }
  return undefined
}

/** Props of {@link DeepSeekModelsEditor}. */
export interface DeepSeekModelsEditorProps {
  /** Effective rows: inherited until the parent materializes an override. */
  models: readonly DeepSeekModelDraft[]
  /** Whether the user layer currently owns the whole array. */
  overridden: boolean
  /** Fallback context capacity used when a row omits its exact value. */
  defaultContextWindow: number | undefined
  /** Fallback output cap used when a row omits its exact value. */
  defaultMaxTokens: number | undefined
  /** Section copy. */
  t: (key: keyof typeof en) => string
  /** Disable every mutation. */
  disabled: boolean
  /** Count of the card's refused saves; each one marks the fields that fail on their rows. */
  attempt: number
  /** Replace the user-owned array after one visible edit. */
  onChange: (models: DeepSeekModelDraft[]) => void
  /** Remove the user-owned array and return to inheritance. */
  onReset: () => void
}

/** One catalog row, with its edits bound to that row's position. */
function CatalogRow({
  index, model, rowKey, order, expanded, failures, disabled, t, defaultContextWindow, defaultMaxTokens,
  models, update, onChange, rowState,
}: {
  readonly index: number
  readonly model: DeepSeekModelDraft
  readonly rowKey: number
  readonly order: ModelRowOrder
  readonly expanded: boolean
  /** The row's failures the last refused save marked. */
  readonly failures: ModelRowFailures
  readonly disabled: boolean
  readonly t: (key: keyof typeof en) => string
  readonly defaultContextWindow: number | undefined
  readonly defaultMaxTokens: number | undefined
  /** The drafted rows this row writes into. */
  readonly models: readonly DeepSeekModelDraft[]
  /** Write one field of this row. */
  readonly update: (index: number, key: CatalogField, value: unknown) => void
  /** Replace the drafted rows. */
  readonly onChange: (models: DeepSeekModelDraft[]) => void
  /** Row identities, disclosures, and capacity text. */
  readonly rowState: ReturnType<typeof useModelRows>
}) {
  /** The field's text: its live keystrokes, else the stored count spelled short. */
  const capacityText = (field: CapacityField): string => {
    const typed = rowState.rows[index]?.editing.get(field)
    if (typed !== undefined) return typed
    const value = model[field]
    return typeof value === 'number' ? formatCapacity(value) : ''
  }
  const settleCapacity = (field: CapacityField): void => {
    const typed = rowState.rows[index]?.editing.get(field)
    if (typed === undefined) return
    // Unreadable text stays on screen: the save-time rejection names a row the
    // user can still see and correct.
    const parsed = parseCapacity(typed)
    if (parsed !== undefined && Number.isNaN(parsed)) return
    rowState.edit(index, field, undefined)
  }
  const capacity = (field: CapacityField, fallback: number | undefined) => ({
    value: capacityText(field),
    placeholder: capacityPlaceholder(field, fallback, t),
    onChange: (text: string) => {
      rowState.edit(index, field, text)
      update(index, field, parseCapacity(text))
    },
    onBlur: () => { settleCapacity(field) },
  })
  const changeField = useCallback((field: 'id' | 'name', value: string | undefined): void => {
    update(index, field, value)
  }, [index, update])
  const idBlur = useCallback((value: string): void => {
    const trimmed = value.trim()
    if (trimmed !== value) update(index, 'id', trimmed)
  }, [index, update])
  const changeModel = useCallback((next: DeepSeekModelDraft): void => {
    onChange(models.map((row, at) => at === index ? next : row))
  }, [index, models, onChange])
  const toggleRow = useCallback((): void => { rowState.toggle(index) }, [index, rowState])
  const removeRow = useCallback((): void => {
    rowState.forget(new Set([index]))
    onChange(models.filter((_model, at) => at !== index).map(entry => ({ ...entry })))
  }, [index, models, onChange, rowState])
  return (
    <ModelRow
      rowKey={rowKey}
      order={order}
      model={model}
      position={index + 1}
      inputField="inputModalities"
      expanded={expanded}
      failures={failures}
      disabled={disabled}
      t={t}
      contextWindow={capacity('contextWindow', defaultContextWindow)}
      maxTokens={capacity('maxTokens', defaultMaxTokens)}
      onFieldChange={changeField}
      onIdBlur={idBlur}
      onChange={changeModel}
      onToggle={toggleRow}
      onRemove={removeRow}
    />
  )
}

/**
 * Render the direct DeepSeek adapter's model catalog: id and display name on
 * each row, capacities and input types behind the row's own disclosure.
 * @param props - effective rows plus the array-level override actions.
 * @returns the catalog editor.
 */
export function DeepSeekModelsEditor(props: DeepSeekModelsEditorProps): ReactNode {
  const failures = modelRowFailures(props.models)
  const rowState = useModelRows(props.models, props.onChange, props.disabled, {
    attempt: props.attempt, failing: failures.map(row => new Set(row.keys())),
  })

  const update = useCallback((index: number, key: CatalogField, value: unknown): void => {
    const next = props.models.map((model, at) => {
      const copy = { ...model }
      if (at !== index) return copy
      if (value === undefined) Reflect.deleteProperty(copy, key)
      else copy[key] = value
      return copy
    })
    props.onChange(next)
  }, [props.models, props.onChange])

  const reset = (): void => {
    rowState.reset()
    props.onReset()
  }

  return (
    <FoldSection
      title={props.t('models')}
      open={rowState.listOpen}
      onToggle={rowState.setListOpen}
      status={props.overridden
        ? (
          <>
            <span className={styles['foldMeta']}>{props.t('modelsCustomized')}</span>
            <button type="button" className={styles['textAction']} disabled={props.disabled} onClick={reset}>
              {props.t('resetModels')}
            </button>
          </>
        )
        : undefined}
    >
      <AnimatedRows className={styles['modelList'] as string} rowKeys={rowState.rows.map(row => String(row.key))} ready resetKey="">
        {props.models.length === 0 ? <p className={styles['modelEmpty']}>{props.t('modelsEmpty')}</p> : null}
        {rowState.rows.map(({ model, key, expanded, order, marked }, index) => (
          <CatalogRow
            key={key}
            index={index}
            model={model}
            rowKey={key}
            order={order}
            expanded={expanded}
            failures={shownFailures(marked, failures[index] as ModelRowFailures)}
            disabled={props.disabled}
            t={props.t}
            defaultContextWindow={props.defaultContextWindow}
            defaultMaxTokens={props.defaultMaxTokens}
            models={props.models}
            update={update}
            onChange={props.onChange}
            rowState={rowState}
          />
        ))}
      </AnimatedRows>
      <button
        type="button"
        className={styles['addModelButton']}
        disabled={props.disabled}
        // An added row declares image input explicitly: the adapter reads an
        // omitted `inputModalities` as text-only, while current DeepSeek models accept images.
        onClick={() => { props.onChange([...props.models.map(model => ({ ...model })), { id: '', inputModalities: ['text', 'image'] }]) }}
      >
        <IconPlusOutlineRegular size={14} />
        {props.t('addModel')}
      </button>
    </FoldSection>
  )
}
