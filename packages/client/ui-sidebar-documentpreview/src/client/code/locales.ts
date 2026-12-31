/** Locale-owned code document renderer copy across shipped languages. */
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'

/** Translation binding for the source renderer's title and failure notice. */
export type CodeBodyLocale = PropsLocale<'sidebarCodePreview'>

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** Code document renderer name shown in the viewer switcher. */
    sidebarCodePreview: keyof typeof zh
  }
}

/** Simplified Chinese dictionary and key source. */
export const zh = {
  title: '代码',
  failed: '代码查看器加载失败',
}

/** English dictionary with the same keys. */
export const en = {
  title: 'Code',
  failed: 'Could not load the code viewer',
} satisfies Record<keyof typeof zh, string>

/** Japanese copy, checked against the English keys. */
export const ja = {
  title: 'コード',
  failed: 'コードビューアーを読み込めません',
} satisfies Record<keyof typeof en, string>

/** Spanish dictionary, checked against the English keys. */
export const es = {
  title: 'Código',
  failed: 'No se pudo cargar el visor de código',
} satisfies Record<keyof typeof en, string>

/** French dictionary, checked against the English keys. */
export const fr = {
  title: 'Coder',
  failed: 'Impossible de charger la visionneuse de code',
} satisfies Record<keyof typeof en, string>

/** German dictionary, checked against the English keys. */
export const de = {
  title: 'Code',
  failed: 'Codeansicht konnte nicht geladen werden',
} satisfies Record<keyof typeof en, string>

/** Russian dictionary, checked against the English keys. */
export const ru = {
  title: 'Код',
  failed: 'Не удалось загрузить просмотр кода',
} satisfies Record<keyof typeof en, string>

/** Portuguese dictionary, checked against the English keys. */
export const pt = {
  title: 'Código',
  failed: 'Não foi possível carregar o visualizador de código',
} satisfies Record<keyof typeof en, string>
