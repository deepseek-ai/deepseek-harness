---
description: "Ask the agent to tell the user what it just found or finished and what it will do next."
kind: "package-reference"
---

# @deepseek-ai/dsh-progress-updates

English | [中文](README.zh.md)

## Summary

Ask the agent to tell the user what it just found or finished and what it will do next.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

<a id="use-this-package"></a>
## Use this package

Mount this row in a preset or profile. Set the row’s `disabled` field to `true` to turn off the guidance.

```yaml
- id: progress-updates
  name: '@deepseek-ai/dsh-progress-updates'
```

<a id="understand-the-implementation"></a>
## Understand the implementation

The plugin registers the `behavior:progress-updates` system prompt section in its mounting scope. Unloading the row removes its registration.

<a id="further-exploration"></a>
## Further Exploration

- [System prompt assembly](../../../docs/subsystems/system-prompt.md)

<a id="model-experience"></a>
## Model Experience

### Progress updates

#### What the model sees

The section follows the persona prefix.

##### Progress update instructions

```markdown
Send the user a 1–2 sentence update before starting and at natural checkpoints so they can follow along. Say what you just found or finished, and what you're doing next.
```

#### Token effect

The fixed text adds input tokens to requests in scope.

#### KV Cache effect

The text stays stable across steps so the prefix remains reusable.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- The model chooses when to send each update and what to say.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
