.text
Lbase:
// The end of __TEXT after __eh_frame in the pinned Intel framework.
.globl _stub_address
.set _stub_address, 0xc6cc400
.macro image_target name, address
.set \name, Lbase + (\address - _stub_address)
.endm
image_target Lfocus_owning,       0x5924310
image_target Lprimary_continue,   0x5808a27
image_target Lsecondary_continue, 0x5808a67
image_target Lrelease_capture,    0x308b2f0
image_target Lstock_focus,        0x281c3f0
image_target Lcontents_focus,     0x281fb20
image_target Lframe_widget,       0x1d4b5e0
image_target Lset_page_focus,     0x1c9d580
image_target Lget_focused_frame,  0x0faeda0
image_target Lcontents_for_frame, 0x0a4ca60
image_target Lfocused_tree,       0x19d12d0
image_target Ltop_level_view,     0x14ca460

// AccessibilityHasFocus also checks the key window on macOS.
.set Lview_focus, 0xe0
.include "focus-stubs-sysv-x64.inc"
