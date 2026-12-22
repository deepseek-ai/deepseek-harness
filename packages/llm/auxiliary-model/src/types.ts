/** Metadata for tasks that choose a model independently of the conversation. */
import type { LocalizedText } from '@deepseek-ai/dsh-package-manifest'

declare module '@deepseek-ai/cordis' {
  interface Events {
    /**
     * Active auxiliary tasks changed. Read the current declarations with list().
     * @mode emit
     */
    'auxiliary-model/changed'(): void
  }
}

/** One task's settings key, translated name and policy when the user has no override. */
export interface AuxiliarySlotDescriptor {
  /** The Loader row of the declaring plugin. Omission selects a built-in page. */
  readonly rowId?: string
  /** The independent auxiliary-model-<id> preference row. */
  readonly settingsNs: string
  /** Select existing locale-owned copy for requests with special data or permission requirements. */
  readonly notice?: 'history' | 'fullAccess' | 'sessionLog'
  readonly id: string
  readonly label: LocalizedText
  /** 'conversation' follows the current conversation's provider and model. 'auxiliary' follows the shared default. */
  readonly defaultModel: 'conversation' | 'auxiliary'
  /** Lowest uses the least effort the selected model supports. Inherit permits the shared auxiliary effort. */
  readonly defaultEffort: 'lowest' | 'inherit'
}

/** Live choices in one task's independent Loader row. */
export interface AuxiliaryTaskPreference {
  model?: { provider: string; model: string } | 'auxiliary' | 'conversation' | undefined
  reasoningEffort?: string | undefined
}
