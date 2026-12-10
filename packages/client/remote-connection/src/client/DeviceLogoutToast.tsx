/** Immediate device sign-out feedback, visible after closing settings. */
import { useMemo } from 'react'
import { IconWarningOutlineMedium, Toast } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { DeviceOperationsFace } from './device-operations.ts'
import type {} from './device-locales.ts'

/**
 * Show the next device-specific sign-out result in the shell.
 * @param props - device notices, dismissal action and localized messages.
 * @returns the active notice, or nothing while there is no result.
 */
export function DeviceLogoutToast({ useDeviceLogout, dismissDeviceNotice, t }:
  Pick<InjectFace<DeviceOperationsFace>, 'useDeviceLogout' | 'dismissDeviceNotice'> & PropsLocale<'remoteDevices'>) {
  const notice = useDeviceLogout(state => state.notices[0])
  const toast = useMemo(() => notice && {
    notice,
    dismiss: () => { dismissDeviceNotice(notice.sequence) },
  }, [dismissDeviceNotice, notice])
  if (!toast) return null
  return <Toast key={toast.notice.sequence} text={t(`logout.${toast.notice.outcome}`, { name: toast.notice.name })}
    onDone={toast.dismiss}
    {...toast.notice.outcome === 'completed' ? { tone: 'success' as const } : { icon: <IconWarningOutlineMedium /> }} />
}
