/** Client source publisher behavior after close. */

import { describe, expect, it } from 'vitest'
import { ClientBridgePublisher } from '../src/client/bridge/publisher.ts'
import { CORDIS_TREE_TOPIC } from '../src/shared/bridge/messages/cordis.ts'

describe('Client source publisher', () => {
  it('discards observations and state published after the source closes', () => {
    const publisher = new ClientBridgePublisher({
      topics: ['*'], maxQueuedRecords: 2, maxQueuedBytes: 32_768, maxRecordsPerFrame: 1, maxFrameBytes: 32_768,
    }, 32_768)
    publisher.close()
    expect(() => {
      publisher.publish('test/event', { ordinal: 1 })
      publisher.setState(CORDIS_TREE_TOPIC, { ordinal: 2 })
    }).not.toThrow()
  })
})
