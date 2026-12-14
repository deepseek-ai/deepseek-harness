/**
 * Protocol addressing helpers for Thread-as-Chat: `createThreadChat`, `isThreadChat` and `parentChatOf`.
 */

import { describe, expect, it } from 'vitest'
import {
  type ChatRef, createThreadChat, isThreadChat, parentChatOf, type ThreadChatRef,
} from '@deepseek-ai/cordis-plugin-im-core'

describe('createThreadChat', () => {
  it('derives a deterministic child ThreadChatRef from a group or topic parent', () => {
    const group: ChatRef = { id: 'oc_group1', type: 'group', name: 'Engineering' }
    const thread = createThreadChat(group, 'om_root1')
    expect(thread).toEqual({
      id: 'oc_group1#om_root1',
      type: 'thread',
      parent: { id: 'oc_group1', type: 'group', name: 'Engineering' },
      rootMessageId: 'om_root1',
    })
    expect('name' in thread).toBe(false)

    const topic: ChatRef = { id: 'oc_topic1', type: 'topic' }
    const named = createThreadChat(topic, 'om_root2', 'Release checklist')
    expect(named).toEqual({
      id: 'oc_topic1#om_root2',
      type: 'thread',
      name: 'Release checklist',
      parent: { id: 'oc_topic1', type: 'topic' },
      rootMessageId: 'om_root2',
    })
    expect('name' in named.parent).toBe(false)
  })

  it('trims surrounding whitespace from rootMessageId', () => {
    const parent: ChatRef = { id: 'oc_group1', type: 'group' }
    const thread = createThreadChat(parent, '  om_root1 \t\n')
    expect(thread.id).toBe('oc_group1#om_root1')
    expect(thread.rootMessageId).toBe('om_root1')
  })

  it('strips extra nesting and stray fields from parent', () => {
    const grandparent: ChatRef = { id: 'oc_grand', type: 'group' }
    const pollutedParent: ChatRef = {
      id: 'oc_group1',
      type: 'group',
      name: 'General',
      parent: grandparent,
      rootMessageId: 'om_stale',
    }
    const thread = createThreadChat(pollutedParent, 'om_root1')
    expect(thread.parent).toEqual({ id: 'oc_group1', type: 'group', name: 'General' })
    expect(thread.parent).not.toBe(pollutedParent)
    expect('parent' in thread.parent).toBe(false)
    expect('rootMessageId' in thread.parent).toBe(false)
  })

  it('rejects nested threads when parent.type is thread', () => {
    const group: ChatRef = { id: 'oc_group1', type: 'group' }
    const child = createThreadChat(group, 'om_root1')
    expect(() => createThreadChat(child, 'om_nested')).toThrow(TypeError)
    expect(() => createThreadChat(child, 'om_nested')).toThrow(/thread/)
  })

  it('rejects empty or whitespace-only rootMessageId', () => {
    const group: ChatRef = { id: 'oc_group1', type: 'group' }
    for (const bad of ['', ' ', '   \t\n']) {
      expect(() => createThreadChat(group, bad)).toThrow(TypeError)
      expect(() => createThreadChat(group, bad)).toThrow(/rootMessageId/)
    }
  })
})

describe('isThreadChat', () => {
  it('returns true and narrows valid thread chats', () => {
    const group: ChatRef = { id: 'oc_group1', type: 'group' }
    const chat: ChatRef = createThreadChat(group, 'om_root1', 'Topic A')
    expect(isThreadChat(chat)).toBe(true)
    if (isThreadChat(chat)) {
      const narrowed: ThreadChatRef = chat
      expect(narrowed.parent).toEqual(group)
      expect(narrowed.rootMessageId).toBe('om_root1')
    }
  })

  it('returns false for non-thread chats and incomplete thread objects', () => {
    const group: ChatRef = { id: 'oc_group1', type: 'group' }
    expect(isThreadChat({ id: 'u1', type: 'direct' })).toBe(false)
    expect(isThreadChat(group)).toBe(false)
    expect(isThreadChat({ id: 't1', type: 'topic' })).toBe(false)
    expect(isThreadChat({ id: 'oc_group1#om_root1', type: 'thread', rootMessageId: 'om_root1' })).toBe(false)
    expect(isThreadChat({ id: 'oc_group1#om_root1', type: 'thread', parent: group })).toBe(false)
    expect(isThreadChat({ id: 'oc_group1#', type: 'thread', parent: group, rootMessageId: '' })).toBe(false)
  })
})

describe('parentChatOf', () => {
  it('returns the enclosing parent for a thread chat and the chat itself otherwise', () => {
    const direct: ChatRef = { id: 'u1', type: 'direct' }
    const group: ChatRef = { id: 'oc_group1', type: 'group', name: 'Eng' }
    const topic: ChatRef = { id: 'oc_topic1', type: 'topic' }
    const thread = createThreadChat(group, 'om_root1')
    const orphanThread: ChatRef = { id: 'oc_group1#om_root1', type: 'thread', rootMessageId: 'om_root1' }

    expect(parentChatOf(thread)).toEqual(group)
    expect(parentChatOf(thread)).toBe(thread.parent)
    expect(parentChatOf(direct)).toBe(direct)
    expect(parentChatOf(group)).toBe(group)
    expect(parentChatOf(topic)).toBe(topic)
    expect(parentChatOf(orphanThread)).toBe(orphanThread)
  })
})
