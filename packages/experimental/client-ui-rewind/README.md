---
description: "The rewind Remote continues a conversation from before one of its sent messages in a new Session that takes the current one's place, as an optional experimental plugin."
kind: "package-bundle"
---

# @deepseek-ai/dsh-client-ui-rewind

English | [中文](README.zh.md)

## Summary

Provide the `rewind.rewind` Remote: given a conversation and one of its sent messages, the plugin forks the conversation at the completed prefix before that message's Turn through its own fork and archives the conversation with its running work stopped, so the child continues in its place without the retracted message. The child is a seeded Session in the source's Workspace with `origin: 'rewind'` and the source as its parent; the retracted message and everything after it stay readable in the archived source. Default profiles do not install this plugin.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Add the plugin to an initialized Web profile:

```sh
dsh plugin --profile web add @deepseek-ai/dsh-client-ui-rewind
```

The [patch](cordis.patch.yml) adds the `rewind` row after the shipped Web layers; it has no configuration. Remove it with `dsh plugin --profile web remove @deepseek-ai/dsh-client-ui-rewind`; rewound and archived Sessions remain available through ordinary history and the archive list.

`rewind.rewind({ sessionId, retractedUserMessageId })` names the conversation and the `user/message` to retract and returns `{ newSessionId, sourceArchived }`: the child identity and whether the source archive committed. The child inherits the completed prefix before the Turn that carries the message: the log through the last `turn/end` before that Turn and the standalone events after it, as the ordinary fork selects its latest completed prefix, so the inherited prefix never begins with the queue insert that carries the retracted message. A message sent inside a Turn, such as a steering message, retracts the whole Turn that carries it; a message outside every Turn, such as a compaction summary after the last Turn ended, cannot be retracted. A message the source had queued during an earlier Turn stays in the inherited queue, which the child cancels before its setup, so the retracted message never runs again. The child joins the source's Workspace and keeps its working directory and Agent preset, and the Chat draws no inherited-history divider in it: the inherited history is the conversation's own. The caller titles and opens it, as the Branch action titles its child. Once the child is published, the source is archived with its running work stopped, so it leaves the sidebar for the archive list, from which it can be restored. An archive that fails is logged and reported through `sourceArchived: false`, leaving the source listed and possibly still running; the child is returned either way. The child's `origin: 'rewind'` and `parentSession` name the source, so a reader follows the lineage back through archived sources. A settled rewind leaves the source open to another.

The Host refuses a source whose rewind is in flight with `rewind/in-flight`, so two controls or two pages cannot rewind one source at once; a message outside every Turn or without a preceding completed Turn with `session/fork-unavailable`; a subagent or a side conversation with `gateway/bad-request`, as the child could take neither one's place; and an unknown Session with `session/not-found`. A child whose Workspace attachment failed is published and reported with `session/workspace-attach-failed`, and the source is not archived. No refusal creates a child.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

[`src/index.ts`](src/index.ts) is the Host half, the `rewind` Remote service; its `rewind` forks through [`src/fork.ts`](src/fork.ts), archives the source through the Workspace registry with `stopActivity`, and returns `{ newSessionId, sourceArchived }`. The fork observes the source through `sessionQuery`, refuses a subagent or side source, locates the retracted `user/message` and the `turn/start` before it, requires a preceding `turn/end` and extends the cut over standalone events after it while stopping at the first queued input, resolves the source's Workspace across its parent lineage, composes the Agent preset, forks the source `SessionData` at the cut with `origin: 'rewind'` and the source as `parentSession`, and publishes the child through `agents.createFromData`; the child's setup clears its inbox before mounting the preset, so the `agent/created` injections that follow are kept and a failed cancel rolls the creation back. The generated [`/remote`](package.json) entry carries the Remote definitions a Client plugin mounts.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

- [Experimental packages](../README.md) — publication and isolation policy.
- [Session Controller](../../api/session-controller/README.md) — the ordinary fork whose completed-prefix rule and `data.fork()` path the rewind cut follows.
- [Session](../../core/session/README.md) — `SessionData.fork()` and the `rewind` Session origin.
- [Chat](../../client/ui-chat/README.md) — the inherited-history divider a rewind child omits.
- [Side conversations](../client-ui-sidechat/README.md) — plugin-owned fork composition and pre-setup inbox clearing.
- [Workspace](../../workspace/workspace/README.md) — the archive that stops the source's running work.

-----

<a id="model-experience"></a>
## Model Experience

None, as this plugin adds no model-facing input: the child is an ordinary fork whose inherited prefix the Session fork already records, and the canceled inherited input is an inbox splice outside the model-visible surface.

#### KV Cache effect

None; the package does not modify model requests.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **No confirmation step** — the Remote archives the source at once and stops its running Turn; the archive is reversible from the archive list.
- **Workspace file changes stay on disk** — rewinding forks the Session log without reverting filesystem edits or external side effects made during retracted Turns.
- **Relationships recorded after the cut stay on the source** — the archived source keeps everything recorded on it; plugins that fold Session events see only records retained in the child's inherited prefix.
- **Archive failure keeps both Sessions** — when the archive fails after the child is published, `sourceArchived` is `false`, the source stays listed beside the child, possibly still running, and the failure is logged on the Host.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
