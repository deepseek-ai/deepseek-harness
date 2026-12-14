/**
 * Direct-child and recursive descendant discovery from parent-owned catalogs.
 * Listing treats the stored catalog, including an empty one, as the parent's complete membership.
 * @module @deepseek-ai/dsh-subagent
 */
var __addDisposableResource = (this && this.__addDisposableResource) || function (env, value, async) {
    if (value !== null && value !== void 0) {
        if (typeof value !== "object" && typeof value !== "function") throw new TypeError("Object expected.");
        var dispose, inner;
        if (async) {
            if (!Symbol.asyncDispose) throw new TypeError("Symbol.asyncDispose is not defined.");
            dispose = value[Symbol.asyncDispose];
        }
        if (dispose === void 0) {
            if (!Symbol.dispose) throw new TypeError("Symbol.dispose is not defined.");
            dispose = value[Symbol.dispose];
            if (async) inner = dispose;
        }
        if (typeof dispose !== "function") throw new TypeError("Object not disposable.");
        if (inner) dispose = function() { try { inner.call(this); } catch (e) { return Promise.reject(e); } };
        env.stack.push({ value: value, dispose: dispose, async: async });
    }
    else if (async) {
        env.stack.push({ async: true });
    }
    return value;
};
var __disposeResources = (this && this.__disposeResources) || (function (SuppressedError) {
    return function (env) {
        function fail(e) {
            env.error = env.hasError ? new SuppressedError(e, env.error, "An error was suppressed during disposal.") : e;
            env.hasError = true;
        }
        var r, s = 0;
        function next() {
            while (r = env.stack.pop()) {
                try {
                    if (!r.async && s === 1) return s = 0, env.stack.push(r), Promise.resolve().then(next);
                    if (r.dispose) {
                        var result = r.dispose.call(r.value);
                        if (r.async) return s |= 2, Promise.resolve(result).then(next, function(e) { fail(e); return next(); });
                    }
                    else s |= 1;
                }
                catch (e) {
                    fail(e);
                }
            }
            if (s === 1) return env.hasError ? Promise.reject(env.error) : Promise.resolve();
            if (env.hasError) throw env.error;
        }
        return next();
    };
})(typeof SuppressedError === "function" ? SuppressedError : function (error, suppressed, message) {
    var e = new Error(message);
    return e.name = "SuppressedError", e.error = error, e.suppressed = suppressed, e;
});
import { SubagentError } from "./error.js";
import { isAgentName, joinAgentPath } from "./names.js";
/**
 * Read the parent's live or cached catalog, observing the Session on a miss.
 * @param ctx - context carrying the Session store, projections, and optional persistence and query services.
 * @param parentSessionId - parent whose direct children are requested.
 * @param signal - cancellation for stored reads.
 * @returns direct-child rows in parent catalog event order.
 * @throws {@link SubagentError} when query or catalog projection is unavailable.
 */
export async function listChildren(ctx, parentSessionId, signal) {
    const env_1 = { stack: [], error: void 0, hasError: false };
    try {
        const options = signal === undefined ? {} : { signal };
        // An unreadable projection falls back to the observation's normal Session diagnostics.
        const projected = await catalogProjection(ctx, parentSessionId, options).catch(() => undefined);
        if (!signal?.aborted && projected?.values.subagentCatalog !== undefined && !('error' in projected)) {
            return projected.values.subagentCatalog;
        }
        const query = ctx.get('sessionQuery');
        if (query === undefined) {
            throw new SubagentError('listing subagents requires the sessionQuery service (load @deepseek-ai/dsh-session-query)', 'SUBAGENT_CONTROL_QUERY_UNAVAILABLE');
        }
        const parent = __addDisposableResource(env_1, await query.observeSession(parentSessionId, options), false);
        const entries = parent.projections?.values.subagentCatalog;
        if (entries === undefined) {
            throw new SubagentError('listing subagents requires the registered subagentCatalog projection', 'SUBAGENT_CONTROL_PROJECTIONS_UNAVAILABLE');
        }
        return entries;
    }
    catch (e_1) {
        env_1.error = e_1;
        env_1.hasError = true;
    }
    finally {
        __disposeResources(env_1);
    }
}
/** Read only the catalog key. A Session attached during the header lookup takes precedence. */
async function catalogProjection(ctx, id, options) {
    const sessions = ctx.get('sessions');
    let live = sessions?.get(id);
    const stored = live === undefined ? await ctx.get('sessionPersistence')?.stat(id, options) : undefined;
    live ??= sessions?.get(id);
    if (live !== undefined)
        return ctx.sessionProjections.getProjections(live, ['subagentCatalog']);
    if (stored?.header.id === id)
        return ctx.sessionProjections.getProjectionsFromCache(stored.header, ['subagentCatalog']);
    return undefined;
}
/**
 * Walk reachable parent catalogs in stable pre-order without loading Agents.
 * @see SubagentRuntime.listDescendants for failure and cancellation semantics.
 * @param ctx - context carrying the Session store and query service.
 * @param rootSessionId - parent whose catalog starts the traversal.
 * @param signal - cancellation checked around each catalog read.
 * @returns children and branch diagnostics with catalog parent and depth.
 */
export async function listDescendants(ctx, rootSessionId, signal) {
    const sessions = ctx.get('sessions');
    if (sessions === undefined) {
        throw new SubagentError('listing subagents requires the session store (load @deepseek-ai/dsh-session-store)', 'SUBAGENT_CONTROL_SESSION_STORE_UNAVAILABLE');
    }
    const readChildren = async (id) => {
        assertListingNotCancelled(signal);
        let children;
        try {
            children = await listChildren(ctx, id, signal);
        }
        catch (error) {
            assertListingNotCancelled(signal);
            throw error;
        }
        assertListingNotCancelled(signal);
        return children;
    };
    const stack = (await readChildren(rootSessionId))
        .map(entry => ({ entry, parentId: rootSessionId, depth: 1, parentPath: '' }))
        .reverse();
    const visited = new Set([rootSessionId]);
    const result = [];
    for (let position = stack.pop(); position !== undefined; position = stack.pop()) {
        const { entry, parentId, depth, parentPath } = position;
        if (visited.has(entry.id))
            continue;
        visited.add(entry.id);
        const path = joinAgentPath(parentPath, 'name' in entry ? entry.name : undefined);
        const at = { parentId, depth, ...path === undefined ? {} : { path } };
        let children;
        try {
            children = entry.mode === 'external' ? [] : await readChildren(entry.id);
        }
        catch (error) {
            if (error instanceof SubagentError)
                throw error;
            const code = error instanceof Error && 'code' in error ? error.code : undefined;
            result.push({
                kind: 'diagnostic', id: entry.id, ...at,
                reason: code === 'SESSION_QUERY_CORRUPT_SESSION' || code === 'SESSION_QUERY_SOURCE_CONFLICT'
                    ? 'corrupt' : 'unavailable',
            });
            continue;
        }
        if (entry.mode === 'unknown') {
            result.push({ kind: 'diagnostic', id: entry.id, ...at, reason: 'unsupported' });
        }
        else {
            const { createdAt: _createdAt, ...identity } = entry;
            result.push({
                ...identity, kind: 'child', ...at,
                activity: sessions.get(entry.id) === undefined ? 'inactive' : 'running',
                hasChildren: children.length > 0,
            });
        }
        // Catalog event order defines siblings; the stack visits the first one next.
        for (const child of [...children].reverse()) {
            stack.push({ entry: child, parentId: entry.id, depth: depth + 1, parentPath: path });
        }
    }
    return result;
}
/**
 * Resolve a slash-separated name by reading only the catalogs along its path.
 * @param ctx - context carrying the Session query service.
 * @param rootSessionId - tree root whose catalog holds the first name.
 * @param name - candidate full name relative to the root.
 * @param signal - cancellation forwarded to each catalog read.
 * @returns the named member's Session id, or undefined when the text is not a name in this tree.
 * @throws {@link SubagentError} when a catalog dependency is unavailable; Session read failures propagate.
 */
export async function resolveAgentPath(ctx, rootSessionId, name, signal) {
    const segments = name.split('/');
    if (!segments.every(isAgentName))
        return undefined;
    let current = rootSessionId;
    for (const [index, segment] of segments.entries()) {
        const children = await listChildren(ctx, current, signal);
        const child = children.find(entry => 'name' in entry && entry.name === segment);
        if (child === undefined)
            return undefined;
        // External and unknown children own no local Session, so they are the last segment too.
        if (index < segments.length - 1 && child.mode !== 'continuable' && child.mode !== 'one-shot')
            return undefined;
        current = child.id;
    }
    return current;
}
/** Stop the complete traversal when its caller cancels. */
function assertListingNotCancelled(signal) {
    if (signal?.aborted) {
        throw new SubagentError('subagent listing was cancelled', 'CANCELLED');
    }
}
//# sourceMappingURL=list-children.js.map