; Microsoft ml64 syntax. All external references are RIP-relative COFF relocations.
; Offsets apply only to the SHA-256-pinned Electron 44.11.5 Windows x64 image.
option casemap:none

EXTERN focus_owning:PROC
EXTERN stock_focus:PROC
EXTERN contents_focus:PROC
EXTERN frame_widget:PROC
EXTERN set_page_focus:PROC
EXTERN find_frame:PROC
EXTERN contents_for_frame:PROC
EXTERN focused_tree:PROC
EXTERN top_level_view:PROC
EXTERN release_capture:PROC
EXTERN predispatch_continue:PROC
EXTERN guard_dispatch:QWORD

.code

; The input-router delegate is the RenderWidgetHostImpl subobject at +78h.
predispatch PROC
    ; WebInputEvent::modifiers_ is at +34h; kFromDebugger is bit 23.
    test byte ptr [rdx+36h], 80h
    jz predispatch_stock
    mov r10, qword ptr [rcx+80h]
    test r10, r10
    jz predispatch_stock
    mov r11, qword ptr [r10]
    mov r11, qword ptr [r11+210h]
    lea rax, focus_owning
    cmp r11, rax
    jne predispatch_stock
    mov r11, qword ptr [r10+198h]
    or r11, qword ptr [r10+1b0h]
    jz predispatch_stock
    ret
predispatch_stock:
    mov r8, rcx
    mov rcx, qword ptr [rcx+80h]
    jmp predispatch_continue
predispatch ENDP

; The RenderWidgetHostDelegate subobject is WebContentsImpl +38h.
input_focus PROC
    mov r10, qword ptr [rcx+0f8h]
    test r10, r10
    jz input_focus_stock
    mov r11, qword ptr [r10]
    mov r11, qword ptr [r11+210h]
    lea rax, focus_owning
    cmp r11, rax
    jne input_focus_stock
    mov r11, qword ptr [r10+198h]
    or r11, qword ptr [r10+1b0h]
    jnz input_focus_guest
input_focus_stock:
    jmp stock_focus
input_focus ENDP

input_focus_guest PROC FRAME
    sub rsp, 28h
    .allocstack 28h
    .endprolog
    mov rcx, qword ptr [r10+8d8h]
    test rcx, rcx
    jz input_focus_done
    call frame_widget
    test rax, rax
    jz input_focus_done
    mov rcx, rax
    mov dl, 1
    add rsp, 28h
    jmp set_page_focus
input_focus_done:
    add rsp, 28h
    ret
input_focus_guest ENDP

; Called after PageHandler::BringToFront's Activate(). RDI retains the target WebContentsImpl.
; Embedded contents receive page focus, not native focus on their outermost window.
bring_to_front PROC
    mov r10, qword ptr [rdi+1d0h]
    or r10, qword ptr [rdi+1e8h]
    jnz bring_to_front_guest
    mov rcx, rdi
    jmp contents_focus
bring_to_front_guest:
    ; Reuse the framed helper with the RenderWidgetHostDelegate subobject at +38h.
    lea r10, [rdi+38h]
    jmp NEAR PTR input_focus_guest
bring_to_front ENDP

; RCX is the RenderWidgetHostDelegate at WebContentsImpl +38h for key, text and IME input.
input_route PROC
    mov r10, qword ptr [rcx]
    lea r11, focus_owning
    cmp qword ptr [r10+210h], r11
    jne route_stock
    lea r10, [rcx-38h]
    mov r11, qword ptr [r10+1d0h]
    or r11, qword ptr [r10+1e8h]
    jnz guest_widget
route_stock:
    ; RAX and the original arguments remain intact for the existing CFG check.
    jmp qword ptr [guard_dispatch]
input_route ENDP

guest_widget PROC FRAME
    sub rsp, 38h
    .allocstack 38h
    .endprolog
    ; An IME command addressed to a child target keeps its receiving widget.
    mov rcx, qword ptr [r10+910h]
    test rcx, rcx
    jz receiving_widget
    mov qword ptr [rsp+20h], rdx
    mov qword ptr [rsp+28h], r10
    call frame_widget
    mov rdx, qword ptr [rsp+20h]
    mov r10, qword ptr [rsp+28h]
    cmp rax, rdx
    jne receiving_widget
    mov edx, dword ptr [r10+3a4h]
    lea rcx, [r10+238h]
    call find_frame
    test rax, rax
    jz guest_widget_done
    mov rcx, qword ptr [rax+560h]
    test rcx, rcx
    jz guest_widget_null
    add rsp, 38h
    jmp frame_widget
receiving_widget:
    mov rax, rdx
    jmp guest_widget_done
guest_widget_null:
    xor eax, eax
guest_widget_done:
    add rsp, 38h
    ret
guest_widget ENDP

; RCX is EmulationHandler's capture closure (+268h); host_ is at +258h.
; Disable() also reaches this call through SetFocusEmulationEnabled(false).
stop_emulation PROC FRAME
    push rsi
    .pushreg rsi
    push rdi
    .pushreg rdi
    push rbx
    .pushreg rbx
    sub rsp, 20h
    .allocstack 20h
    .endprolog
    mov rsi, rcx
    mov rcx, qword ptr [rcx-10h]
    test rcx, rcx
    jz stop_emulation_done
    call contents_for_frame
    test rax, rax
    jz stop_emulation_done
    mov r10, qword ptr [rax+1d0h]
    or r10, qword ptr [rax+1e8h]
    jz stop_emulation_done
    mov rdi, rax
    mov rcx, rax
    call focused_tree
    lea rdx, [rdi+238h]
    xor ebx, ebx
    cmp rax, rdx
    jne restore_focus
    mov rcx, rdi
    call top_level_view
    test rax, rax
    jz restore_focus
    ; RenderWidgetHostView::AccessibilityHasFocus uses the native view focus.
    mov rcx, rax
    mov rax, qword ptr [rcx]
    mov rax, qword ptr [rax+0d8h]
    call qword ptr [guard_dispatch]
    mov bl, al
restore_focus:
    mov rcx, qword ptr [rdi+910h]
    test rcx, rcx
    jz stop_emulation_done
    call frame_widget
    test rax, rax
    jz stop_emulation_done
    mov rcx, rax
    mov dl, bl
    call set_page_focus
stop_emulation_done:
    mov rcx, rsi
    add rsp, 20h
    pop rbx
    pop rdi
    pop rsi
    jmp release_capture
stop_emulation ENDP

END
