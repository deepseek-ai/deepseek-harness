/**
 * Controlled risk acknowledgement dialog shared by product surfaces that
 * must gate a sensitive action behind an explicit checkbox.
 */
import { Button } from './Button.tsx'
import { Checkbox } from './Checkbox.tsx'
import { Modal } from './Modal.tsx'
import css from './RiskConfirmation.module.css'

/** Auxiliary action offered alongside Cancel and Confirm, such as opening settings. */
export interface RiskConfirmationAction {
  /** Localized button label. */
  readonly label: string
  /** Invoked when the auxiliary button is clicked. */
  readonly onAction: () => void
}

/** Controlled props for {@link RiskConfirmation}. */
export interface RiskConfirmationProps {
  open: boolean
  title: string
  description: string
  acknowledgeLabel: string
  cancelLabel: string
  closeLabel: string
  confirmLabel: string
  /** Optional auxiliary button placed at the leading edge of the footer. */
  secondaryAction?: RiskConfirmationAction | undefined
  acknowledged: boolean
  disabled?: boolean
  onAcknowledgedChange: (acknowledged: boolean) => void
  onCancel: () => void
  onConfirm: () => void
}

/**
 * Render one in-page confirmation whose primary action is unavailable until
 * the caller-controlled acknowledgement is checked.
 * @param props - Controlled dialog copy, acknowledgement state, and callbacks.
 * @returns The warning modal element.
 */
export function RiskConfirmation({
  open,
  title,
  description,
  acknowledgeLabel,
  cancelLabel,
  closeLabel,
  confirmLabel,
  secondaryAction,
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
        <div className={css.actions}>
          {secondaryAction !== undefined && (
            <Button variant="outline" className={css.secondaryAction} onClick={secondaryAction.onAction}>
              {secondaryAction.label}
            </Button>
          )}
          <div className={css.decisionActions}>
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
          </div>
        </div>
      )}
    >
      <p className={css.description}>{description}</p>
      <Checkbox
        className={css.acknowledgement}
        checked={acknowledged}
        disabled={disabled}
        modalAutofocus
        label={acknowledgeLabel}
        onChange={onAcknowledgedChange}
      />
    </Modal>
  )
}
