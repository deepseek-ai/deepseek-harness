.text

// CDP mouse input leaves the embedding WebContents' focus record intact.
.globl _predispatch
_predispatch:
    ldrb w9, [x1, #0x36]
    tbz w9, #7, 1f
    ldr x9, [x0, #0xe0]
    cbz x9, 1f
    b 2f
1:  mov x8, x0
.globl _predispatch_continue
_predispatch_continue:
    .long 0
2:  ldr x10, [x9]
    ldr x10, [x10, #0x210]
.globl _predispatch_delegate
_predispatch_delegate:
    .long 0
    .long 0
    cmp x10, x11
    b.ne 1b
    ldr x10, [x9, #0x178]
    ldr x11, [x9, #0x190]
    orr x10, x10, x11
    cbz x10, 1b
    ret

.globl _predispatch_secondary
_predispatch_secondary:
    ldrb w9, [x1, #0x36]
    tbz w9, #7, 1f
    ldr x9, [x0, #0x80]
    cbz x9, 1f
    ldr x10, [x9]
    ldr x10, [x10, #0x210]
.globl _predispatch_secondary_delegate
_predispatch_secondary_delegate:
    .long 0
    .long 0
    cmp x10, x11
    b.ne 1f
    ldr x10, [x9, #0x178]
    ldr x11, [x9, #0x190]
    orr x10, x10, x11
    cbnz x10, 2f
1:  mov x8, x0
.globl _predispatch_secondary_continue
_predispatch_secondary_continue:
    .long 0
2:  ret

// Focus only the target guest main widget before forwarding CDP input.
.globl _input_focus
_input_focus:
    ldr x9, [x0, #0xe0]
    cbz x9, 1f
    ldr x10, [x9]
    ldr x10, [x10, #0x210]
.globl _focus_delegate
_focus_delegate:
    .long 0
    .long 0
    cmp x10, x11
    b.ne 1f
    ldr x10, [x9, #0x178]
    ldr x11, [x9, #0x190]
    orr x10, x10, x11
    cbnz x10, _guest_widget
1:
.globl _stock_focus
_stock_focus:
    .long 0
    .long 0
    br x16
// X9 retains the RenderWidgetHostDelegate subobject at WebContentsImpl +0x38.
.globl _guest_widget
_guest_widget:
    ldr x0, [x9, #0x8a8]
    cbz x0, 3f
    stp x29, x30, [sp, #-16]!
    mov x29, sp
.globl _main_widget
_main_widget:
    .long 0
    .long 0
    blr x16
    ldp x29, x30, [sp], #16
    cbz x0, 3f
    mov w1, #1
.globl _set_page_focus
_set_page_focus:
    .long 0
    .long 0
    br x16
3:  ret

// Reached through PageHandler::BringToFront's call, so X30 returns to the success response.
// Embedded contents receive page focus, not native focus on their outermost window.
.globl _bring_to_front
_bring_to_front:
    ldr x9, [x20, #0x1b0]
    ldr x10, [x20, #0x1c8]
    orr x9, x10, x9
    cbnz x9, Lbring_to_front_guest
    mov x0, x20
    b _contents_focus
Lbring_to_front_guest:
    add x9, x20, #0x38
    b _guest_widget

// Tail-called from _bring_to_front and returns to the caller's X30.
.globl _contents_focus
_contents_focus:
    .long 0
    .long 0
    br x16

// All three CDP calls pass a non-null RenderWidgetHostDelegate in X0 and its method in X8.
.globl _input_route
_input_route:
    ldr x10, [x0]
    ldr x10, [x10, #0x210]
.globl _route_delegate
_route_delegate:
    .long 0
    .long 0
    cmp x10, x11
    b.ne 2f
    sub x9, x0, #0x38
    ldr x10, [x9, #0x1b0]
    ldr x11, [x9, #0x1c8]
    orr x10, x10, x11
    cbnz x10, 3f
2:  br x8
// An IME command addressed to a child target keeps its receiving widget.
3:  ldr x0, [x9, #0x8e0]
    cbz x0, Lreceiving_widget
    stp x29, x30, [sp, #-32]!
    mov x29, sp
    stp x9, x1, [sp, #16]
    bl Lframe_widget
    ldp x9, x1, [sp, #16]
    cmp x0, x1
    b.ne Lroute_return
    ldr w1, [x9, #0x374]
    add x0, x9, #0x218
.globl _find_frame
_find_frame:
    .long 0
    .long 0
    blr x16
    ldp x29, x30, [sp], #32
    cbz x0, 4f
    ldr x0, [x0, #0x560]
    cbz x0, 4f
.globl _frame_widget
_frame_widget:
Lframe_widget:
    .long 0
    .long 0
    br x16
Lroute_return:
    ldp x29, x30, [sp], #32
Lreceiving_widget:
    mov x0, x1
4:  ret

// Drop the injected page focus when the Emulation handler disables focus.
// Preserve the guest's current browser focus ownership and stock capture cleanup.
.globl _stop_emulation
_stop_emulation:
    stp x20, x19, [sp, #-32]!
    stp x29, x30, [sp, #16]
    add x29, sp, #16
    mov x19, x0
    ldr x0, [x20, #0x258]
    cbz x0, 1f
.globl _contents_for_frame
_contents_for_frame:
    .long 0
    .long 0
    blr x16
    cbz x0, 1f
    ldr x9, [x0, #0x1b0]
    ldr x10, [x0, #0x1c8]
    orr x9, x9, x10
    cbz x9, 1f
    mov x20, x0
.globl _focused_tree
_focused_tree:
    .long 0
    .long 0
    blr x16
    add x9, x20, #0x218
    cmp x0, x9
    b.ne Lnot_focused
    mov x0, x20
.globl _top_level_view
_top_level_view:
    .long 0
    .long 0
    blr x16
    cbz x0, Lnot_focused
    // AccessibilityHasFocus also checks the key window on macOS.
    ldr x8, [x0]
    ldr x8, [x8, #0xe0]
    blr x8
    b Lrestore_focus
Lnot_focused:
    mov w0, #0
Lrestore_focus:
    ldr x9, [x20, #0x8e0]
    mov w20, w0
    mov x0, x9
    cbz x0, 1f
.globl _cleanup_main_widget
_cleanup_main_widget:
    .long 0
    .long 0
    blr x16
    cbz x0, 1f
    mov w1, w20
.globl _cleanup_page_focus
_cleanup_page_focus:
    .long 0
    .long 0
    blr x16
1:  mov x0, x19
    ldp x29, x30, [sp, #16]
    ldp x20, x19, [sp], #32
.globl _release_capture
_release_capture:
    .long 0
    .long 0
    br x16
