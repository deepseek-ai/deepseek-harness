/** User controls for the default subagent route and model-selectable delegation in every session. */

import { useCallback, useId, useState } from 'react'
import {
  Button, IconChevronDownOutlineRegular, IconChevronRightOutlineRegular, Menu, type MenuEntry, Switch, useRetryMenu,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {
  SubagentModelCandidate,
  SubagentModelSelectionCardFace,
  SubagentModelSelectionCardState,
} from './subagent-model-selection-card-controller.ts'
import css from './SubagentModelSelectionFields.module.css'
import fieldCss from './SubagentDefaultModelField.module.css'

/** Plain model state and callbacks supplied by the owning Subagent card. */
export type SubagentModelSelectionFieldsProps = PropsLocale<'settings.subagent'>
  & Pick<SubagentModelSelectionCardFace, 'toggleEnabled' | 'toggleParentModel' | 'toggleModel' | 'setProviderModels' | 'retryCatalog' | 'selectDefault'>
  & { state: SubagentModelSelectionCardState }

interface ProviderGroup {
  providerName: string
  candidates: SubagentModelCandidate[]
}

/** Candidates split into advertised provider groups and stored routes no adapter advertises. */
function groupCandidates(candidates: readonly SubagentModelCandidate[]) {
  const groups = new Map<string, ProviderGroup>()
  const nameCounts = new Map<string, number>()
  const unavailable: SubagentModelCandidate[] = []
  for (const candidate of candidates) {
    if (!candidate.available) {
      unavailable.push(candidate)
      continue
    }
    const group = groups.get(candidate.provider)
    if (group === undefined) {
      nameCounts.set(candidate.providerName, (nameCounts.get(candidate.providerName) ?? 0) + 1)
      groups.set(candidate.provider, {
        providerName: candidate.providerName,
        candidates: [candidate],
      })
    } else {
      group.candidates.push(candidate)
    }
  }
  for (const [provider, group] of groups) {
    if (nameCounts.get(group.providerName) !== 1) group.providerName = `${group.providerName} (${provider})`
  }
  return { groups, unavailable }
}

type ModelRowProps = Pick<SubagentModelSelectionFieldsProps, 't' | 'toggleModel'> & {
  disabled: boolean
  defaultKey: string | undefined
}

function ModelRow({ candidate, t, toggleModel, disabled, defaultKey }: ModelRowProps & { candidate: SubagentModelCandidate }) {
  const locked = candidate.key === defaultKey
  const id = candidate.available ? candidate.model : `${candidate.provider}/${candidate.model}`
  const showName = candidate.available && candidate.modelName !== '' && candidate.modelName !== candidate.model
  return (
    <label className={css.model} data-locked={locked || undefined}>
      <input type="checkbox" checked={candidate.selected} disabled={disabled || locked}
        onChange={() => { toggleModel(candidate.key) }} />
      <span className={css.modelSummary}>
        <span className={css.modelId}>{id}</span>
        {showName && <>{' '}<span className={css.modelName}>{candidate.modelName}</span></>}
      </span>
      {locked && candidate.available && <span className={css.modelStatus}>{t('subagentModelSelectionRequired')}</span>}
      {!candidate.available && <span className={css.modelStatus}>{t('subagentModelSelectionUnavailable')}</span>}
    </label>
  )
}

function ProviderModels({ t, setProviderModels, toggleModel, provider, group, disabled, defaultKey }:
  ModelRowProps & Pick<SubagentModelSelectionFieldsProps, 'setProviderModels'> & {
    provider: string
    group: ProviderGroup
  }) {
  const [expanded, setExpanded] = useState(true)
  const bodyId = useId()
  const selectAll = useCallback(() => { setProviderModels(provider, true) }, [provider, setProviderModels])
  const deselectAll = useCallback(() => { setProviderModels(provider, false) }, [provider, setProviderModels])
  const Chevron = expanded ? IconChevronDownOutlineRegular : IconChevronRightOutlineRegular
  return (
    <div className={css.modelGroup} role="group" aria-label={group.providerName}>
      <div className={css.providerHeader}>
        <button type="button" className={css.providerName} aria-expanded={expanded} aria-controls={bodyId}
          onClick={() => { setExpanded(!expanded) }}>
          {group.providerName}
          <Chevron size={12} />
        </button>
        <div className={css.providerActions}>
          <Button size="sm" variant="ghost" disabled={disabled} onClick={selectAll}>
            {t('subagentModelSelectionSelectAll')}
          </Button>
          <span className={css.divider} aria-hidden="true" />
          <Button size="sm" variant="ghost" disabled={disabled} onClick={deselectAll}>
            {t('subagentModelSelectionDeselectAll')}
          </Button>
        </div>
      </div>
      <div id={bodyId} hidden={!expanded}>
        {group.candidates.map(candidate => (
          <ModelRow key={candidate.key} candidate={candidate} t={t} disabled={disabled} defaultKey={defaultKey} toggleModel={toggleModel} />
        ))}
      </div>
    </div>
  )
}

/**
 * Render the permission switch, the default route and the authorized models grouped by provider.
 * @param props - locale copy, the card snapshot, and its actions.
 * @returns The default picker in both modes and the provider list when model selection is enabled.
 */
export function SubagentModelSelectionFields(props: SubagentModelSelectionFieldsProps) {
  const { t, state, selectDefault } = props
  const defaultId = useId()
  const [open, setOpen] = useState(false)
  const disabled = !state.writable || state.saving
  if (open && disabled) setOpen(false)
  const { groups: availableGroups, unavailable } = groupCandidates(state.candidates)
  const defaults = groupCandidates(state.defaultCandidates)
  const inherit = t('subagentDefaultModelInherit')
  const defaultKey = state.defaultKey ?? ''
  const inheritByDefault = state.defaultKey === undefined
  const items: MenuEntry[] = [{ id: '', label: inherit }]
  let defaultLabel = inherit
  for (const [provider, group] of defaults.groups) {
    items.push({ type: 'label', id: `provider:${provider}`, text: group.providerName })
    for (const model of group.candidates) {
      const fullName = `${model.modelName} · ${group.providerName}`
      items.push({ id: model.key, label: (
        <>
          <span aria-hidden="true" title={model.modelName}>{model.modelName}</span>
          <span className={fieldCss.srOnly}>{fullName}</span>
        </>
      ) })
      if (model.key === defaultKey) defaultLabel = fullName
    }
  }
  if (defaults.unavailable.length > 0) {
    items.push({ type: 'label', id: 'unavailable', text: t('subagentModelSelectionUnavailableGroup') })
    for (const model of defaults.unavailable) {
      const label = `${model.provider}/${model.model}`
      items.push({ id: model.key, label })
      if (model.key === defaultKey) defaultLabel = label
    }
  }
  const catalogFeedback = (
    <>
      {state.catalogStatus === 'loading'
        ? <p className={css.notice} role="status">{t('subagentModelSelectionLoading')}</p>
        : null}
      {state.catalogPartial
        ? <p className={css.notice}>{t('subagentModelSelectionPartial')}</p>
        : null}
    </>
  )
  const closeMenu = useCallback((): void => { setOpen(false) }, [])
  const selectDefaultRoute = useCallback((key: string): void => {
    setOpen(false)
    if (key !== defaultKey) selectDefault(key === '' ? undefined : key)
  }, [defaultKey, selectDefault])
  const menu = useRetryMenu(items, selectDefaultRoute, {
    failed: state.catalogStatus === 'error', loading: state.catalogStatus === 'loading',
    message: t('subagentModelSelectionLoadFailed'), retryLabel: t('subagentModelSelectionRetry'),
    loadingLabel: t('subagentModelSelectionLoading'), onRetry: props.retryCatalog,
  })
  return (
    <>
      <div className={css.permission}>
        <div className={css.toggleRow}>
          <span className={css.toggleLabel}>{t('subagentModelSelectionToggle')}</span>
          <Switch
            checked={state.enabled}
            label={t('subagentModelSelectionToggle')}
            disabled={disabled}
            onChange={props.toggleEnabled}
          />
        </div>
        <p className={css.hint}>
          {t(state.enabled ? 'subagentModelSelectionChoose' : 'subagentModelSelectionOff')}
        </p>
      </div>
      <div className={css.toggleRow}>
        <div className={css.permission}>
          <label id={`${defaultId}-label`} htmlFor={defaultId}>{t('subagentDefaultModel')}</label>
          <p className={css.hint} id={`${defaultId}-hint`}>{t('subagentDefaultModelHint')}</p>
        </div>
        <Menu
          className={fieldCss.anchor}
          portal align="end" autoFocus minWidthFromAnchor
          open={open} onClose={closeMenu}
          {...menu} selectedId={defaultKey}
          anchor={(
            <button type="button" id={defaultId} className={fieldCss.select} disabled={disabled}
              aria-haspopup="menu" aria-expanded={open}
              aria-labelledby={`${defaultId}-label ${defaultId}-value`} aria-describedby={`${defaultId}-hint`}
              onClick={() => { setOpen(!open) }}>
              <span id={`${defaultId}-value`} className={fieldCss.value}>{defaultLabel}</span>
              <IconChevronDownOutlineRegular size={12} className={fieldCss.chevron} />
            </button>
          )}
        />
      </div>
      {!state.enabled && state.catalogPartial && catalogFeedback}
      {state.enabled && (
        <div className={css.selection}>
          {catalogFeedback}
          <fieldset className={css.models}>
            <legend>{t('subagentModelSelectionAllowed')}</legend>
            <label className={css.model} data-locked={inheritByDefault || undefined}>
              <input type="checkbox" checked={state.allowParentModel} disabled={disabled || inheritByDefault}
                aria-label={inherit} onChange={props.toggleParentModel} />
              <span className={css.modelId}>{inherit}</span>
              {inheritByDefault && <span className={css.modelStatus}>{t('subagentModelSelectionRequired')}</span>}
            </label>
            {[...availableGroups].map(([provider, group]) => (
              <ProviderModels key={provider} provider={provider} group={group} t={t} disabled={disabled}
                defaultKey={state.defaultKey} toggleModel={props.toggleModel} setProviderModels={props.setProviderModels} />
            ))}
            {unavailable.length > 0 && (
              <div className={css.modelGroup}>
                <div className={css.providerName}>{t('subagentModelSelectionUnavailableGroup')}</div>
                {unavailable.map(candidate => (
                  <ModelRow key={candidate.key} candidate={candidate} t={t} disabled={disabled}
                    defaultKey={state.defaultKey} toggleModel={props.toggleModel} />
                ))}
              </div>
            )}
            {state.catalogStatus === 'ready' && state.candidates.length === 0 && (
              <p className={css.notice}>{t('subagentModelSelectionEmpty')}</p>
            )}
          </fieldset>
        </div>
      )}
      {state.conflicted
        ? <p className={css.conflict} role="status">{t('subagentModelSelectionConflict')}</p>
        : null}
    </>
  )
}
