/** Recognition of configuration rows that mount their configuration as rows. */

import { sameCordisPackage } from '@deepseek-ai/dsh-official-bundles'

/**
 * Whether a configuration row is a group: it carries the `group` marker, or it names the group plugin by its Loader
 * builtin or by either name of its aliased package, with or without the marker.
 * @param row - a configuration row; the patch parser accepts rows whose name is not a string.
 * @returns whether the row's configuration holds rows.
 */
export function isGroupRow(row: { readonly group?: unknown; readonly name?: unknown } | null | undefined): boolean {
  return row?.group === true || row?.name === 'cordis:group'
    || (typeof row?.name === 'string' && sameCordisPackage(row.name, '@deepseek-ai/cordis-plugin-group'))
}
