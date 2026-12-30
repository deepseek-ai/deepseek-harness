/** Public declarations understood by the Client API map. Export names are the scanner's fixed roles. */
export type {
  Context as SERVICE,
  Events as EVENT,
  EventsService as EVENT_SERVICE,
  ComponentRegistry as REGISTRY_SERVICE,
  Service as SERVICE_PROVIDER,
} from '@deepseek-ai/cordis'

export type { SlotRegistry as SLOT_REGISTRY } from '@deepseek-ai/dsh-client-ui-renderer/client'

export type {
  SlotMap as SLOT,
  SlotFactoryMap as SLOT_FACTORY,
  SlotCore as SLOT_CORE,
  RegisterFactory as SLOT_REGISTER_FACTORY,
  PropsRenderSlots as SLOT_RENDER,
  RenderFactorySlot as SLOT_RENDER_FACTORY,
} from '@deepseek-ai/dsh-client-ui-slots/client'

export type {
  TypertClientRemote as REMOTE_CLIENT,
  TypertRemoteNamespaceMap as REMOTE_NAMESPACES,
  TypertRemoteMap as REMOTE_ENDPOINTS,
  TypertRemoteScopeMap as REMOTE_SCOPES,
} from '@deepseek-ai/dsh-typert-protocol/types'
