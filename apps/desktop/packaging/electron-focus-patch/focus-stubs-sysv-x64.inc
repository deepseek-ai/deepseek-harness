// The RenderWidgetHostDelegate subobject is at WebContentsImpl + 0x38.
// Only the WebContents delegate has the expected focus implementation in its vtable.
.macro require_guest_delegate fallback
    testq %r10, %r10
    jz \fallback
    movq (%r10), %r11
    leaq Lfocus_owning(%rip), %rax
    cmpq %rax, 0x210(%r11)
    jne \fallback
    movq 0x178(%r10), %r11
    orq 0x190(%r10), %r11
    jz \fallback
.endm

Linput_focus:
    movq 0xe0(%rdi), %r10
    require_guest_delegate Lstock_focus
    movq 0x8a8(%r10), %rdi
    jmp Lfocus_guest_frame

// PageHandler keeps its target in R14 across Activate().
Lbring_to_front:
    movq %r14, %rdi
    movq 0x1b0(%rdi), %r11
    orq 0x1c8(%rdi), %r11
    jz Lcontents_focus
    movq 0x8e0(%rdi), %rdi
Lfocus_guest_frame:
    testq %rdi, %rdi
    jz Lreturn
    pushq %rbp
    movq %rsp, %rbp
    call Lframe_widget
    popq %rbp
    testq %rax, %rax
    jz Lreturn
    movq %rax, %rdi
    movl $1, %esi
    jmp Lset_page_focus
Lreturn:
    retq

// RDI is the RenderWidgetHostDelegate at WebContentsImpl + 0x38 for key, text and IME input.
Linput_route:
    movq %rdi, %r10
    require_guest_delegate Lroute_stock
    // An IME command addressed to a child target keeps its receiving widget.
    movq 0x8a8(%r10), %rdi
    testq %rdi, %rdi
    jz Lreceiving_widget
    pushq %rbp
    movq %rsp, %rbp
    pushq %r10
    pushq %rsi
    call Lframe_widget
    popq %rsi
    popq %r10
    cmpq %rsi, %rax
    jne Lroute_return
    leaq 0x1e0(%r10), %rdi
    call Lget_focused_frame
    popq %rbp
    testq %rax, %rax
    jz Lreturn
    movq 0x560(%rax), %rax
    testq %rax, %rax
    jz Lreturn
    movq %rax, %rdi
    jmp Lframe_widget
Lroute_return:
    popq %rbp
Lreceiving_widget:
    movq %rsi, %rax
    retq
Lroute_stock:
    movq (%rdi), %rax
    jmpq *0x108(%rax)

// WebInputEvent::kFromDebugger is bit 23 of the modifiers. Other events retain native focus routing.
.macro predispatch offset, stock, continuation
    testb $0x80, 0x36(%rsi)
    jz \stock
    movq \offset(%rdi), %r10
    require_guest_delegate \stock
    retq
\stock:
    pushq %rbp
    movq %rsp, %rbp
    movq %rdi, %rax
    jmp \continuation
.endm

Lpredispatch:
    predispatch 0xe0, Lprimary_stock, Lprimary_continue
Lpredispatch_secondary:
    predispatch 0x80, Lsecondary_stock, Lsecondary_continue

// RDI addresses the capture closure at EmulationHandler + 0x268. host_ is at +0x258.
Lstop_emulation:
    pushq %rbp
    movq %rsp, %rbp
    pushq %rbx
    pushq %r14
    movq %rdi, %rbx
    movq -0x10(%rdi), %rdi
    testq %rdi, %rdi
    jz Lrelease
    call Lcontents_for_frame
    testq %rax, %rax
    jz Lrelease
    movq 0x1b0(%rax), %r11
    orq 0x1c8(%rax), %r11
    jz Lrelease
    movq %rax, %r14
    movq %rax, %rdi
    call Lfocused_tree
    leaq 0x218(%r14), %rcx
    cmpq %rcx, %rax
    jne Lnot_focused
    movq %r14, %rdi
    call Ltop_level_view
    testq %rax, %rax
    jz Lnot_focused
    movq %rax, %rdi
    movq (%rdi), %rax
    callq *Lview_focus(%rax)
    jmp Lrestore_focus
Lnot_focused:
    xorl %eax, %eax
Lrestore_focus:
    movq 0x8e0(%r14), %rdi
    movb %al, %r14b
    testq %rdi, %rdi
    jz Lrelease
    call Lframe_widget
    testq %rax, %rax
    jz Lrelease
    movq %rax, %rdi
    movzbl %r14b, %esi
    call Lset_page_focus
Lrelease:
    movq %rbx, %rdi
    popq %r14
    popq %rbx
    popq %rbp
    jmp Lrelease_capture

// Absolute offsets keep all RIP-relative branches resolved inside one assembler section.
.macro entry_offset name, entry
.globl \name
.set \name, \entry - Lbase
.endm
entry_offset _input_focus, Linput_focus
entry_offset _bring_to_front, Lbring_to_front
entry_offset _input_route, Linput_route
entry_offset _predispatch, Lpredispatch
entry_offset _predispatch_secondary, Lpredispatch_secondary
entry_offset _stop_emulation, Lstop_emulation
