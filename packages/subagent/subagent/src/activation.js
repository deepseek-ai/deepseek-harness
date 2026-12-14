/** Execution-period records, capacity slots, child serialization, and local result capture.
 * @module @deepseek-ai/dsh-subagent/activation
 */
import { foldConsumedWorkForEvent } from '@deepseek-ai/dsh-agent';
import { assertNever } from '@deepseek-ai/dsh-util-values';
import { epochStopReason } from "./lifecycle.js";
import { SubagentError } from "./error.js";
/** Process-local capacity shared by every member of a subagent tree. */
export class ActivationPool {
    slots = new Set();
    /** Slots reserved by starting, resident, or stopping children. */
    get size() {
        return this.slots.size;
    }
    /**
     * Reserve before reconstruction; release also tolerates unpublished rollback.
     * @param capacity - the maximum simultaneous activations in this pool.
     * @returns an idempotent slot release.
     */
    reserve(capacity) {
        if (this.slots.size >= capacity) {
            throw new SubagentError(`subagent limit reached (active child limit: ${capacity}); wait for an existing child to finish `
                + 'or complete this work with the current agents', 'ACTIVATION_LIMIT_REACHED');
        }
        const slot = Symbol();
        this.slots.add(slot);
        return () => { this.slots.delete(slot); };
    }
}
/**
 * Read the live Agent retained by local execution.
 * @param activation - the managed local or external execution.
 * @returns the local Agent, absent for an external run.
 */
export function activationAgent(activation) {
    return activation.kind === 'local' ? activation.handle.agent : undefined;
}
/**
 * Require local residency before accepting further input.
 * @param activation - execution targeted by message delivery.
 * @returns the local activation.
 * @throws when the external backend cannot accept another message.
 */
export function requireLocalActivation(activation) {
    switch (activation.kind) {
        case 'local': return activation;
        case 'external':
            throw new SubagentError(`subagent "${activation.childId}" does not accept follow-up input`, 'NOT_CONTINUABLE');
        /* v8 ignore next 2 -- Both execution kinds are handled above. */
        default: return assertNever(activation);
    }
}
/**
 * Retain local failures whose turn ending could not be committed.
 * @param activation - exact local Agent and epoch receiving the scoped observers.
 * @param wake - notify its settlement watcher when failure changes readiness.
 */
export function observeLocalFailure(activation, wake) {
    const child = activation.handle.agent;
    child.ctx.on('agent/error', ({ agent }) => {
        if (agent !== child)
            return;
        activation.failureAt = child.session.seq;
        wake();
    });
    child.ctx.on('session/event', (session, event) => {
        if (session === child.session && event.type === 'turn/end'
            && activation.failureAt !== undefined && event.seq >= activation.failureAt) {
            activation.failureAt = undefined;
        }
    });
}
/**
 * Fold one committed child event into the result its epoch settles with.
 * `session/event` dispatch discards a listener exception, so each fold keeps
 * its first one and stops; {@link captureLocalResult} rethrows it.
 * @param activation - the resident local execution that owns the child.
 * @param event - the child Session event just committed.
 */
export function foldLocalResult(activation, event) {
    if (activation.outputFailure === undefined) {
        try {
            activation.output.push(event);
        }
        catch (error) {
            activation.outputFailure = { error };
        }
    }
    if (activation.workFailure === undefined) {
        try {
            activation.work = foldConsumedWorkForEvent(activation.work, event);
        }
        catch (error) {
            activation.workFailure = { error };
        }
    }
}
/**
 * Say why the accounting turn ended when the stop reason alone hides it: an
 * error by its code and any HTTP status, omitting its message, which may carry
 * a raw response body, and a stop the user requested.
 * @param ending - the accounting turn's recorded ending, if any.
 * @returns the diagnostic text, or `undefined` for every other ending.
 */
function endingDiagnostic(ending) {
    if (ending?.kind === 'error') {
        const { code, status } = ending.error;
        return `Subagent failure (code: ${code}${status === undefined ? '' : `; HTTP status: ${status}`})`;
    }
    if (ending?.kind === 'aborted' && ending.reason.kind === 'user')
        return 'The user stopped this subagent.';
    return undefined;
}
/**
 * Capture local output and retain failures without a later committed turn ending.
 * @param activation - the settled local execution and any structured result.
 * @returns final output, stop reason, committed structured value, and, when the
 *   accounting turn failed or the user stopped it, a diagnostic saying so.
 * @throws the first error a fold of this epoch's events threw; the stop-reason
 *   fold is not consulted after a retained live failure.
 */
export function captureLocalResult(activation) {
    if (activation.outputFailure !== undefined)
        throw activation.outputFailure.error;
    if (activation.failureAt === undefined && activation.workFailure !== undefined)
        throw activation.workFailure.error;
    const output = activation.output.collect() ?? [];
    const stopReason = activation.failureAt === undefined ? epochStopReason(activation.work ?? { droppedUnrun: false }) : 'error';
    const diagnostic = activation.failureAt === undefined ? endingDiagnostic(activation.work?.end?.data.reason) : undefined;
    const result = diagnostic === undefined ? { output, stopReason } : { output, stopReason, diagnostic };
    const structured = activation.structured;
    if (structured !== undefined) {
        const captured = structured.captured();
        if (captured !== undefined)
            return { ...result, structured: captured.value };
        if (stopReason === 'completed')
            return { output, stopReason: 'error' };
    }
    return result;
}
/** Serialize each durable child's delivery, release, and disposal. */
export class ChildLock {
    tails = new Map();
    /**
     * Run `operation` after every previously queued operation for `childId`.
     * @param childId - the durable child whose operations are linearized.
     * @param operation - the critical section to run in order.
     * @returns the operation's own settlement.
     */
    run(childId, operation) {
        const previous = this.tails.get(childId) ?? Promise.resolve();
        const result = previous.then(operation, operation);
        // Absorb rejections in the chaining tail so one failed critical section
        // cannot reject an unrelated later caller.
        const tail = result.then(() => undefined, () => undefined);
        this.tails.set(childId, tail);
        void tail.then(() => {
            if (this.tails.get(childId) === tail)
                this.tails.delete(childId);
        });
        return result;
    }
}
//# sourceMappingURL=activation.js.map