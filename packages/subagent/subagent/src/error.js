/**
 * Typed failures shared by subagent service and provider operations.
 *
 * @module @deepseek-ai/dsh-subagent
 */
import { HarnessError } from '@deepseek-ai/dsh-llm';
/** Typed failure for the subagent seam; `code` is one {@link SubagentErrorCode}. */
export class SubagentError extends HarnessError {
    code;
    /**
     * @param message - reason and next step for the caller.
     * @param code - failure class.
     * @param options - standard `cause` chaining.
     */
    constructor(message, code, options) {
        super(message, code, options);
        this.name = 'SubagentError';
        this.code = code;
    }
}
//# sourceMappingURL=error.js.map