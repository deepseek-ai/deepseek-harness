.text
Lbase:
// Executable alignment padding immediately before v8_code_start_for_profiler_.
.globl _stub_address
.set _stub_address, 0x5e43840
.macro image_target name, address
.set \name, Lbase + (\address - _stub_address)
.endm
image_target Lfocus_owning,       0x86ffbf0
image_target Lprimary_continue,   0x8603427
image_target Lsecondary_continue, 0x8603467
image_target Lrelease_capture,    0x62cbcb0
image_target Lstock_focus,        0x85fff20
image_target Lcontents_focus,     0x5d31390
image_target Lframe_widget,       0x478b9d0
image_target Lset_page_focus,     0x54a50c0
image_target Lget_focused_frame,  0x40a2fd0
image_target Lcontents_for_frame, 0x3e74780
image_target Lfocused_tree,       0x578daf0
image_target Ltop_level_view,     0x508b4b0

// RenderWidgetHostView::HasFocus queries the Aura window's focus client.
.set Lview_focus, 0x70
.include "focus-stubs-sysv-x64.inc"
