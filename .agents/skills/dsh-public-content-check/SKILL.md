---
name: dsh-public-content-check
description: Use when a deepseek-harness change affects how user data is collected, kept, sent, or shared; adds product or model names, external links, recordings, or test data; changes user-visible statements, labels, or the names of settings, flags, or environment variables; or lists, recommends, or describes third-party plugins, vendors, or projects — to check that public content is accurate and discloses nothing unintended, and to write the Public-facing impact statement of the pull request.
---

# Checking public content

This repository, its history, and the packages built from it are public. People who use DeepSeek Harness, write plugins for it, or evaluate it read that content without the discussion that produced it, and they act on it: whether to enable a setting, which model to expect, which plugin to install. This skill checks that what they read is accurate and that a change publishes nothing it was not meant to. **REQUIRED BACKGROUND:** [dsh-prose-standard](../dsh-prose-standard/SKILL.md) owns the complete-proposition rule this skill applies. It is guidance, not a script.

## Principles

- Public text describes the product's behavior accurately. When the behavior is not what was intended, change the behavior; do not change the wording to obscure it.
- Keep public-facing content relevant to the project and its technical purpose. Use professional, respectful language and avoid unrelated commentary, personal remarks, and unsupported speculation.

## The two questions

Ask both about each statement, name, list, and piece of data the change adds or alters:

1. **Accuracy.** What would a reasonable reader infer, and is that inference accurate and supported? Correct an inaccurate statement, or the behavior it describes. For a statement that is accurate but unsupported, add the evidence or narrow the statement to what the evidence supports; do not treat it as false.
2. **Disclosure.** Does the change disclose confidential information, personal information, or other material not meant for public distribution? Replace such material with a public or synthetic equivalent. Ask the requester when its publication status is unclear.

Shipped product behavior must be described accurately. Disclosure checks must not be used to omit or obscure information users need to understand that behavior.

The categories below cover common cases. Apply the same principles to other relevant cases.

## Review scope

Include all content that may become publicly accessible: tracked files, commit history, branch names, pull-request metadata, and published package contents. Published packages include source files and source maps, so code comments are in scope. Experimental or disabled-by-default code is also in scope.

Apply this skill before committing or publishing changes. Removing content in a later commit does not necessarily remove it from accessible history.

## Categories

### 1. User data and privacy

Applies when a change adds or alters which user data the product collects, keeps, sends, or shares; the destination; the condition; the default; how a user turns it off; or any text that describes these. User data includes conversation content, file contents and paths, identifiers, usage events, feedback, the list of installed plugins, and logs or diagnostic files the product uploads.

- The owning package README states in one place: what is sent, to which destination, under which condition, the default, how to turn it off, and what turning it off does not affect. For request fields and headers, the [wire reference](../../../docs/deepseek-llm-api-wire-extensions.md) states the same facts.
- State each condition as a user can observe it: the destination host, the setting, the kind of request. A provider id or an internal route name qualifies only when the documentation defines it.
- Say that a flow is on by default in the first sentence that describes it.
- When a payload carries an identifier, name it and say what it is derived from.
- Name each recipient that this project does not operate.
- For data kept on the user's machine, state where it is kept and which action deletes it.
- For what a receiving service does with the data, such as retention, access, and use, cite the published policy. The repository cannot establish those facts.
- A new destination, a new category of data, a wider sending condition, or a change from off to on by default is a product decision. Confirm with the requester that the change reflects an explicit decision. Document the resulting behavior and relevant design rationale in the owning [Agent Note](../../notes/README.md), without including confidential information.

### 2. Non-public information

Applies to confidential information, such as unreleased products, internal codenames, internal hosts, paths, and documents; to personal information; to non-public customer and partner information; and to real data in tests, fixtures, recordings, and screenshots.

- Use product or model names that their owners have already publicly announced or documented, that the [default model catalog](../../../packages/llm/llm-deepseek/src/models.ts) contained before the change, or that are explicitly authorized for publication as part of the change. Ask the requester when the status is unclear.
- Use clearly synthetic identifiers such as `test-model`, `fixture-model`, or `mock-model` when a real identifier is unnecessary. Avoid identifiers that could be mistaken for actual or announced products, including ones formed by extending a released naming series.
- Hosts and addresses in tests and examples come from the ranges reserved for documentation: `example.com`, `.test`, `.example`, and `.invalid` ([RFC 2606](https://www.rfc-editor.org/rfc/rfc2606)), and `192.0.2.0/24` ([RFC 5737](https://www.rfc-editor.org/rfc/rfc5737)). Accounts and paths use placeholders such as `user@example.com` and `/home/user`.
- Record sessions, snapshots, screenshots, and GIFs in an isolated environment that holds no personal or unrelated data, and read the result before committing: paths, account names, environment values, and earlier conversations can enter a recording without anyone typing them.
- Prefer publicly accessible references. When a source is not publicly accessible, cite an appropriate public reference or restate only the information suited to public distribution; ask the requester when its publication status is unclear. Issue and pull-request numbers stay; do not restate non-public content from the issue or pull request they identify.
- Do not include non-public customer or partner information, or personal information, without authorization. Ask the requester when no authorization is recorded.
- Commit messages, branch names, and pull-request titles describe the change accurately and use terminology suitable for public distribution.
- If a commit contains material not intended for public distribution, rewrite that commit before pushing, so that no commit on the branch contains the material; a later commit that removes it may leave it in accessible history. If the commit has already been pushed, notify the requester. If the material has already been published, notify the maintainers through an appropriate private channel.

### 3. Claims and commitments

Applies to text that tells a reader what the product does, guarantees, supports, or will do: UI copy, setting labels and descriptions, READMEs and docs, config JSDoc, diagnostics, upgrade guides, and the names of settings, flags, environment variables, events, and exported identifiers.

- A statement names the same scope as the code condition it describes. Read the text beside the condition; a narrower or broader statement on either side is a defect. When a user-facing statement and the code disagree, find the recorded decision and change whichever one departs from it; ask the requester when no record exists.
- `only`, `never`, `always`, `all`, `anonymous`, `private`, and `secure` each make a substantive claim. For behavior this repository implements, keep one only when the code enforces the claim and a test covers it; otherwise state the scope that is enforced. For a claim that depends on a service or policy outside the repository, cite the published source.
- `official`, `supported`, `certified`, `verified`, `trusted`, `recommended`, and `partner` each imply a status, relationship, or assurance. Use one only where the owning documentation defines it, or where the sentence itself says who maintains, operates, or checked the thing. Write `tested with` for what a check exercised. `experimental` has the meaning the [experimental status](../../../packages/experimental/README.md#status) gives it.
- A name asserts too. Name a setting, flag, environment variable, or event for its effect: `allowCustomEndpoint` states what a flag permits; `debugOverride` does not.
- State what the tracked code does. A statement about future behavior, a release, or a date needs a published source.
- A performance or quality figure states what was measured, on which version and hardware, and where the measurement is recorded.
- When behavior changes, the same change updates every statement of the old behavior: READMEs, documentation in both languages, settings copy in every locale, config JSDoc, and the recorded snapshots that show the text.

### 4. Third parties

References to third-party projects are factual, appropriately scoped, and clear about whether they imply compatibility, endorsement, affiliation, or support. This applies when the project lists, recommends, ranks, allows, blocks, compares, or describes a plugin, provider, model, project, vendor, or person outside this repository: for example a compatibility sample, a default set, an allowlist or blocklist, a recommendation shown to users, or a workaround comment.

- Beside a list, describe its actual purpose and effect: how its entries were selected and what inclusion means. For example, "Selected by `<selection rule>` for compatibility analysis. Inclusion does not imply endorsement, certification, or a recommendation."
- Name the list and its identifiers for the selection rule (`compatibilitySample`), not for a judgment (`trustedPlugins`).
- When a list changes behavior, for example its entries load by default, skip a prompt, or are blocked, document the effect on listed and unlisted entries. When it changes no behavior, say so.
- State the order when a reader could take it for a ranking.
- A recommendation shown to users states its basis and who maintains the recommended item.
- An entry that blocks or warns about a third-party item states the observed behavior and the affected versions.
- Avoid unsupported judgments about quality, reliability, or intent. Base technical assessments on observable behavior and relevant evidence, and give the version and how the behavior was observed: "version 2.1 returns HTTP 400 for an empty tool list", not "its API is broken".
- A statement about community packages as a group states facts, for example that this project has not reviewed them. [CONTRIBUTING](../../../CONTRIBUTING.md) states the project's position on community work.

### 5. Sample content

Applies to example prompts, test strings, placeholder text, and the content of demonstration recordings and screenshots.

- Prefer synthetic, task-relevant examples that are neutral in tone and free of unnecessary personal information, real-world references, and unrelated commentary.
- Check every visible region of a screenshot or recording, including window titles, sidebars, paths, and account names.

## Matters with another owner

This skill identifies the following and stops. Tell the requester and name the matter; do not decide it.

- **Licenses and attribution.** The generated [third-party notices](../../../THIRD_PARTY_NOTICES.md) list declared dependencies. Code or assets copied into the tree need the requester's decision.
- **Brand assets and marks.** The [brand guidelines](../../../BRAND_GUIDELINES.md) own the use of this project's brand assets. Using another owner's mark needs the requester's decision.
- **Security defects.** How much a commit message, comment, or test may state about a defect before a fixed release is available.
- **Legal statements.** Privacy policies, terms, and regulatory statements.

## What this skill does not cover

- Credentials and secrets: [root AGENTS.md](../../../AGENTS.md) owns that rule.
- Text the model reads: [agent-experience](../agent-experience/SKILL.md) and the model-perspective check in [dsh-code-review](../dsh-code-review/SKILL.md).
- Residue of the authoring session in prose: [dsh-trim-cot-leakage](../dsh-trim-cot-leakage/SKILL.md).
- Breaking changes that users must act on: [dsh-create-upgrade-guide](../dsh-create-upgrade-guide/SKILL.md).

## Workflow

1. Collect the content in the review scope: the diff, each commit message on the branch, the branch name, and the title.
2. Find the candidates. Read every added or altered request, header, stored file, default, list, name, recording, and user-facing statement. Searching for `official`, `verified`, `trusted`, `recommended`, `supported`, `only`, `never`, `anonymous`, host names, and model identifiers finds some of them; a new request field or a list of package names has no keyword.
3. Apply the two questions to each candidate, and correct the text or the behavior.
4. Update each description the change makes stale.
5. Tell the requester about each matter that has another owner.
6. Write the pull-request statement.

## Pull-request statement

Every pull-request description carries a **Public-facing impact** statement in Changes, as [dsh-pr-description](../dsh-pr-description/SKILL.md) requires. Summarize material changes to user data handling, documented behavior, product commitments, and third-party references. Write `**Public-facing impact:** None.` when there are none.

A change is material when it alters how user data is handled; adds or alters a statement that makes a substantive claim or implies a status, relationship, or assurance; or adds or alters a third-party list, recommendation, or block. Include anything else the two questions found. Rewording that leaves the meaning unchanged is not material.

Describe the final state of the change rather than the review process. Do not reproduce confidential material.

A reviewer compares the statement with the diff; a material change that the statement omits is a finding.
