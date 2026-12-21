/**
 * Types navigation parameters by resource protocol or tab kind. Narrow by address before reading
 * parameters. Indexed access avoids duplicate undefined union members when neither map has extensions.
 * @see [The Tab domain](../../../README.md#the-tab-domain)
 */

/** The values of a record, as one union. */
type ValuesOf<T> = T[keyof T]

/** Resource type → the parameters a resource of that type accepts. Merge-extensible. */
export interface SidebarRightResourceParamsMap {}

/** What `openResource` accepts as `params`: a declared resource type's parameters, or `undefined` for none. */
export type SidebarRightResourceParams = ValuesOf<{
  declared: SidebarRightResourceParamsMap[keyof SidebarRightResourceParamsMap]
  none: undefined
}>

/** Tab kind → the parameters a page of that kind accepts. Merge-extensible. */
export interface SidebarRightTabParamsMap {}

/**
 * What `openTab(kind)` accepts as `params` for one kind: its declared parameters,
 * or `undefined` for none; a kind that declares none accepts only `undefined`.
 */
export type SidebarRightTabParamsFor<K extends string> =
  | (K extends keyof SidebarRightTabParamsMap ? SidebarRightTabParamsMap[K] : never)
  | undefined

/** Every declared page kind's parameters, or `undefined` for none. */
export type SidebarRightTabParams = ValuesOf<{
  declared: SidebarRightTabParamsMap[keyof SidebarRightTabParamsMap]
  none: undefined
}>

/** What a body may find in `navigation.params`: either map's values, or `undefined` when the opener gave none. */
export type SidebarRightNavigationParams = ValuesOf<{
  resource: SidebarRightResourceParams
  tab: SidebarRightTabParams
}>
