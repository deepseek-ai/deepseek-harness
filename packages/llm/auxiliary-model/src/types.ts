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
  readonly id: string
  readonly label: LocalizedText
  /** 'conversation' follows the current conversation's provider and model. 'auxiliary' follows the shared default. */
  readonly defaultModel: 'conversation' | 'auxiliary'
}

/** Live choices in one task's independent Loader row. */
export interface AuxiliaryTaskPreference {
  model?: { provider: string; model: string } | 'auxiliary' | 'conversation' | undefined
  reasoningEffort?: string | undefined
}
