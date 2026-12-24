---
description: "Records a persistence type transition and its compatibility acknowledgement."
kind: persistence-change
---

# 2026-12-16-browser-screenshot-css-viewport

English | [中文](2026-12-16-browser-screenshot-css-viewport.zh.md)

## Summary

An image reference can specify its logical width and height in `coordinateSpace`. When the preview size differs, `requestImageHandleText()` includes a per-axis conversion from preview pixels to logical coordinates.

## Table of Contents

- [Declaration](#declaration)
- [Compatibility](#compatibility)
- [Verification](#verification)
- [Dev Note](#dev-note)

<a id="declaration"></a>
## Declaration

```yaml persistence-change
schemaVersion: 1
id: 2026-12-16-browser-screenshot-css-viewport
baseline: false
changes:
  - root: "event:agent/inbox/spliced"
    previous: "2026-11-25-latest-reminder-source"
    after: "064abf4a542493ad90cdd42f52ed034337eea53d31e0fc9e5f07199f5151b409"
    decision: same-version
  - root: "event:assistant/attempt"
    previous: "2026-12-23-max-tokens-lowered-cap"
    after: "d21d617b54a3e5e7fa3bfd44b17bdca34e7c39f50204755af55b7e99a471b828"
    decision: same-version
  - root: "event:assistant/message"
    previous: "2026-12-23-max-tokens-lowered-cap"
    after: "a45a01321b7adfd7ee48b35a7de5cd6a569b79e0470754f3e86560a0b3dcf3b8"
    decision: same-version
  - root: "event:compaction/summary"
    previous: "2026-12-13-compaction-summary-request-omissions"
    after: "f151c803f717d852766ce71c23ad0b9ecf42c752ac529d240f31d36998055674"
    decision: same-version
  - root: "event:developer/message"
    previous: "2026-11-25-latest-reminder-source"
    after: "2e8625ba2484145038031ef1e70c05298574d4ecd35b80b2974d5ea4888df597"
    decision: same-version
  - root: "event:session/title-llm-request"
    previous: "2026-11-25-latest-reminder-source"
    after: "934873e3036cb8354cc0677f821b6b61f2bc5d83fb56154bd7a3027a9118986a"
    decision: same-version
  - root: "event:system/message"
    previous: "2026-10-21-system-section-admissions"
    after: "59f8cd636e82054bd420ffc7c763a3e2211c57eed9cc2c5b45131fc4a15462fc"
    decision: same-version
  - root: "event:team/message/queued"
    previous: "2026-09-16-session-format-v4"
    after: "9119de827b0684d4d6bbc0ca7fcd1f5410fde211b9ddb28bb245694d21729e14"
    decision: same-version
  - root: "event:tool/ptc-dispatch"
    previous: "2026-10-05-ptc-operation-metadata"
    after: "ea9f50a8b7fc4f004c0c0146e62cd3a22a4200664712a41d6f9617af3afc1ec2"
    decision: same-version
  - root: "event:tool/result"
    previous: "2026-09-16-session-format-v4"
    after: "17192b50dbce4e099357665050a752401e2e8a24524215e39349bab8ac9b5d05"
    decision: same-version
  - root: "event:user/message"
    previous: "2026-11-25-latest-reminder-source"
    after: "41f33aa1ade0e3abfbe9faf9651c900ee02162a549b4d8e9cfaa07835cfd3cec"
    decision: same-version
```

<a id="compatibility"></a>
## Compatibility

Older readers can ignore the optional `coordinateSpace` field and display the same image. New readers omit the conversion notice for references without this field. Image identity and stored bytes are unchanged.

<a id="verification"></a>
## Verification

LLM tests cover smaller, larger and equal-size previews, absent dimensions and two references to the same bytes.

<a id="dev-note"></a>
## Dev Note

None.
