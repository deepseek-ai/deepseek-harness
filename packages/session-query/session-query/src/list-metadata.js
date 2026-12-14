/** Session-list metadata projection definition registered by `SessionQueryEngine`. */
import { z } from 'zod';
const sessionListMetadataSchema = z.object({
    blank: z.boolean(),
    lastPromptAt: z.number().nullable(),
});
/** Advance blankness and human-prompt recency without retaining history. */
function applySessionListMetadata(state, event) {
    const blank = state.blank && event.type !== 'turn/start';
    const lastPromptAt = event.type === 'user/message' && event.data.source.kind === 'user'
        ? event.time
        : state.lastPromptAt;
    return blank === state.blank && lastPromptAt === state.lastPromptAt
        ? state
        : { blank, lastPromptAt };
}
/** Blankness and latest human-prompt time folded per Session; persisted at state version 1. */
export const sessionListMetadataDefinition = {
    key: 'sessionListMetadata',
    stateSchema: sessionListMetadataSchema,
    init: () => ({ blank: true, lastPromptAt: null }),
    apply: applySessionListMetadata,
    wire: { viewSchema: sessionListMetadataSchema, view: state => state },
    stateVersion: 1,
};
//# sourceMappingURL=list-metadata.js.map