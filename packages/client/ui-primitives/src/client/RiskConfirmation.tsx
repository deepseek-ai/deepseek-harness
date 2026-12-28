/**
 * Controlled risk acknowledgement dialog shared by product surfaces that
 * must gate a sensitive action behind an explicit checkbox.
 */
import type { ReactNode } from 'react'
import { Button } from './Button.tsx'
import { Checkbox } from './Checkbox.tsx'
import { Modal } from './Modal.tsx'
import css from './RiskConfirmation.module.css'

/** Caller-controlled checkbox, below the acknowledgement, that opts out of later confirmations. */
export interface RiskConfirmationRemember {
  /** Localized checkbox label. */
  readonly label: string
  readonly checked: boolean
  readonly onChange: (checked: boolean) => void
}

/** Controlled props for {@link RiskConfirmation}. */
export interface RiskConfirmationProps {
  open: boolean
  title: string
  description: string
  /** Optional middle content rendered between the description and the acknowledgement checkbox. */
  children?: ReactNode | undefined
  acknowledgeLabel: string
  /** Optional opt-out checkbox; it does not gate the confirm button, and the caller applies it on confirm. */
  remember?: RiskConfirmationRemember | undefined
  cancelLabel: string
  closeLabel: string
  confirmLabel: string
  acknowledged: boolean
  disabled?: boolean
  onAcknowledgedChange: (acknowledged: boolean) => void
  onCancel: () => void
  onConfirm: () => void
}

/**
 * Render one in-page confirmation whose primary action is unavailable until
 * the caller-controlled acknowledgement is checked.
 * @param props - Controlled dialog copy, optional middle content, checkbox state, and callbacks.
 * @returns The warning modal element.
 */
export function RiskConfirmation({
  open,
  title,
  description,
  children,
  acknowledgeLabel,
  remember,
  cancelLabel,
  closeLabel,
  confirmLabel,
  acknowledged,
  disabled = false,
  onAcknowledgedChange,
  onCancel,
  onConfirm,
}: RiskConfirmationProps) {
  return (
    <Modal
      open={open}
      onClose={onCancel}
      title={title}
      tone="warning"
      closeLabel={closeLabel}
      className={css.confirmation ?? ''}
      contentClassName={css.confirmationContent ?? ''}
      footer={(
        <>
          <Button variant="outline" className={css.modalAction} onClick={onCancel}>
            {cancelLabel}
          </Button>
          <Button
            variant="primary"
            className={css.confirmAction}
            disabled={disabled || !acknowledged}
            onClick={onConfirm}
          >
            {confirmLabel}
          </Button>
        </>
      )}
    >
      <p className={css.description}>{description}</p>
      {children}
      <Checkbox
        className={css.acknowledgement}
        checked={acknowledged}
        disabled={disabled}
        modalAutofocus
        label={acknowledgeLabel}
        onChange={onAcknowledgedChange}
      />
      {remember !== undefined && (
        <Checkbox
          className={css.remember}
          checked={remember.checked}
          disabled={disabled}
          label={remember.label}
          onChange={remember.onChange}
        />
      )}
    </Modal>
  )
}
