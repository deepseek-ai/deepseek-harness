/** Direct component fixture for the tree's framework seats; integration specs use the real renderer. */
import { useMemo } from 'react'
import type { ReactNode } from 'react'
import { makeTranslate, responsiveHooks, themeHooks } from '@deepseek-ai/dsh-client-test-runtime'
import type { FactoryComponentPropsOf, FactoryLocalComponent } from '@deepseek-ai/dsh-client-ui-slots/client'
import { FileTree } from '../src/client/FileTree.tsx'
import type { FileTreeInput, TreeEntry } from '../src/client/FileTree.tsx'
import { en } from '../src/client/locales.ts'

export type Accessory = FactoryLocalComponent<'sidebar.files.tree', 'accessory'>

function unused(): never {
  throw new Error('Unexpected tree framework seat')
}

// Declared apart from `seats` so the fixture's signature names this type alone: the type of `seats` contains
// renderer types that this package's declarations cannot name, which TypeScript 7 rejects (TS2883).
const translate = makeTranslate(en)

const seats = {
  t: translate,
  renderFactorySlot: unused,
  useSessions: unused,
  useSessionStatus: unused,
  useSessionRetainInfo: unused,
  useSessionAccess: unused,
  useWorkspaces: unused,
  useWorkspaceAccess: unused,
  useRemoteAccess: unused,
  usePanelInfo: unused,
  useResource: unused,
  useContextMenu: unused,
  ...responsiveHooks(), ...themeHooks(),
}

/** Supply selected local Components through the same local-props-only binding as the renderer. */
export function TreeFixture(
  { accessory, t = translate, ...input }: FileTreeInput & { accessory?: Accessory | undefined; t?: typeof translate },
): ReactNode {
  const useFactorySlot = ((_name: 'accessory', fallback: Accessory) => {
    const Selected = accessory ?? fallback
    return useMemo(() => function Bound({ entry }: { entry: TreeEntry }) {
      return <Selected {...seats} t={t} entry={entry} />
    }, [Selected, t])
  }) as FactoryComponentPropsOf<'sidebar.files.tree'>['useFactorySlot']
  return <FileTree {...seats} t={t} {...input} useFactorySlot={useFactorySlot} />
}
