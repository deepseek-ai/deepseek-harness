var __runInitializers = (this && this.__runInitializers) || function (thisArg, initializers, value) {
    var useValue = arguments.length > 2;
    for (var i = 0; i < initializers.length; i++) {
        value = useValue ? initializers[i].call(thisArg, value) : initializers[i].call(thisArg);
    }
    return useValue ? value : void 0;
};
var __esDecorate = (this && this.__esDecorate) || function (ctor, descriptorIn, decorators, contextIn, initializers, extraInitializers) {
    function accept(f) { if (f !== void 0 && typeof f !== "function") throw new TypeError("Function expected"); return f; }
    var kind = contextIn.kind, key = kind === "getter" ? "get" : kind === "setter" ? "set" : "value";
    var target = !descriptorIn && ctor ? contextIn["static"] ? ctor : ctor.prototype : null;
    var descriptor = descriptorIn || (target ? Object.getOwnPropertyDescriptor(target, contextIn.name) : {});
    var _, done = false;
    for (var i = decorators.length - 1; i >= 0; i--) {
        var context = {};
        for (var p in contextIn) context[p] = p === "access" ? {} : contextIn[p];
        for (var p in contextIn.access) context.access[p] = contextIn.access[p];
        context.addInitializer = function (f) { if (done) throw new TypeError("Cannot add initializers after decoration has completed"); extraInitializers.push(accept(f || null)); };
        var result = (0, decorators[i])(kind === "accessor" ? { get: descriptor.get, set: descriptor.set } : descriptor[key], context);
        if (kind === "accessor") {
            if (result === void 0) continue;
            if (result === null || typeof result !== "object") throw new TypeError("Object expected");
            if (_ = accept(result.get)) descriptor.get = _;
            if (_ = accept(result.set)) descriptor.set = _;
            if (_ = accept(result.init)) initializers.unshift(_);
        }
        else if (_ = accept(result)) {
            if (kind === "field") initializers.unshift(_);
            else descriptor[key] = _;
        }
    }
    if (target) Object.defineProperty(target, contextIn.name, descriptor);
    done = true;
};
import { Service } from '@deepseek-ai/cordis';
import { brandString } from '@deepseek-ai/dsh-brand';
import z from '@deepseek-ai/schemastery';
import { z as zod } from 'zod';
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol';
import { SANDBOX_MODES, setSandboxMode } from '@deepseek-ai/dsh-sandbox-policy';
import { APPROVAL_POLICIES, setApprovalPolicy } from '@deepseek-ai/dsh-user-approval';
/**
 * Returned when effective knob values match no available preset. Clients may
 * show it as the current value, but it is never a switch target or event payload.
 */
export const CUSTOM_PRESET = 'custom';
/** Canonical identity of the experimental per-call review preset. */
export const AUTO_PRESET = 'auto';
/**
 * Fixed execution bundle for the live Auto integration. `ask` routes reviewer
 * denials to the user; a stored Auto identity also matches `never`, which a
 * delegated child pins so its reviewer denials stay final.
 */
const AUTO_PRESET_SPEC = {
    sandbox: 'danger-full-access',
    approval: 'ask',
};
const permissionStateSchema = zod.object({
    preset: zod.string().nullable(),
    sandbox: zod.union([
        zod.literal('read-only'),
        zod.literal('workspace-write'),
        zod.literal('danger-full-access'),
    ]).nullable(),
    approval: zod.union([zod.literal('ask'), zod.literal('never')]).nullable(),
    seeded: zod.boolean(),
}).strict();
/** State for the empty log: every knob at its composition default. */
const EMPTY_KNOBS = { preset: null, sandbox: null, approval: null };
/**
 * One-event permission-state transition (the projection unit's `apply`). Unrelated
 * events return the same reference — the registry's change gate.
 * @param state - the folded knob state before `event`.
 * @param event - one committed session event.
 * @returns the next state; the same reference when the event is unrelated.
 */
function applyPermissionEvent(state, event) {
    switch (event.type) {
        case 'permission/preset':
            return { ...state, preset: event.data.preset };
        case 'sandbox/mode':
            return { ...state, sandbox: event.data.mode };
        case 'approval/policy':
            return { ...state, approval: event.data.policy };
        case 'session/end-seed':
            return { ...state, seeded: true };
        default:
            return state;
    }
}
/**
 * Render a failed switch for the Remote caller. `emit()` aggregates listener
 * failures, so prefer their messages over the wrapper text; a fence or
 * validation hint must survive the round trip.
 * @param error - the thrown value from the preset application.
 * @returns the actionable message, joined when several listeners failed.
 */
function failureMessage(error) {
    if (error instanceof AggregateError) {
        /* v8 ignore next -- listener failures are Error instances */
        return error.errors.map(member => member instanceof Error ? member.message : String(member)).join('; ');
    }
    /* v8 ignore next -- the setters and the log append only throw Error subclasses */
    return error instanceof Error ? error.message : String(error);
}
/**
 * Owns the deployment's configured permission presets, the fixed Auto
 * integration hook, and their write path. Requires a confining `ctx.shell` executor and
 * `ctx.approval`; unmatched knob values are reported as
 * {@link CUSTOM_PRESET}, not an error.
 */
let PermissionPresetService = (() => {
    let _classSuper = TypertRemoteService;
    let _instanceExtraInitializers = [];
    let _catalog_decorators;
    let _setPreset_decorators;
    return class PermissionPresetService extends _classSuper {
        static {
            const _metadata = typeof Symbol === "function" && Symbol.metadata ? Object.create(_classSuper[Symbol.metadata] ?? null) : void 0;
            _catalog_decorators = [Remote('catalog')];
            _setPreset_decorators = [Remote({ name: 'set' })];
            __esDecorate(this, null, _catalog_decorators, { kind: "method", name: "catalog", static: false, private: false, access: { has: obj => "catalog" in obj, get: obj => obj.catalog }, metadata: _metadata }, null, _instanceExtraInitializers);
            __esDecorate(this, null, _setPreset_decorators, { kind: "method", name: "setPreset", static: false, private: false, access: { has: obj => "setPreset" in obj, get: obj => obj.setPreset }, metadata: _metadata }, null, _instanceExtraInitializers);
            if (_metadata) Object.defineProperty(this, Symbol.metadata, { enumerable: true, configurable: true, writable: true, value: _metadata });
        }
        // Inline schema call: the config catalog walks `static Config` statically.
        static Config = z.object({
            presets: z.dict(z.object({
                sandbox: z.union(SANDBOX_MODES).required(),
                approval: z.union(APPROVAL_POLICIES).required(),
                name: z.string(),
                description: z.string(),
            })).default({
                'workspace-write': {
                    sandbox: 'workspace-write', approval: 'ask',
                    name: 'workspace-write', description: 'Write inside the workspace and permitted temporary directories; wider retries require approval.',
                },
                'danger-full-access': {
                    sandbox: 'danger-full-access', approval: 'never',
                    name: 'danger-full-access', description: 'Full file access without approval prompts.',
                },
            }),
            defaultPreset: z.string().volatile(),
        });
        static inject = ['shell', 'approval', 'sessions', 'agents', 'sessionProjections'];
        presets = __runInitializers(this, _instanceExtraInitializers);
        autoAdmit;
        defaultSettings;
        permissionProjectionHandle;
        constructor(ctx, config) {
            super(ctx, 'permissionPresets');
            ctx.inject(['settings'], (child) => { child.effect(() => child.settings.configure({ auto: false }, ctx.fiber)); });
            // The schema defaulted the table — the cast records that runtime fact.
            this.presets = config.presets;
            if (CUSTOM_PRESET in this.presets) {
                throw new Error(`permission: "${CUSTOM_PRESET}" is reserved for the derived not-a-preset state and cannot name a table entry`);
            }
            if (AUTO_PRESET in this.presets) {
                throw new Error(`permission: "${AUTO_PRESET}" is reserved and cannot name a configured preset`);
            }
            if (ctx.shell.sandboxMode === undefined) {
                throw new Error('permission: the mounted bash executor does not confine (no sandboxMode) — presets bundle a sandbox mode, so composing this plugin over an unconfined executor is a misconfiguration');
            }
            const inferredDefault = this.derive(EMPTY_KNOBS);
            const defaultPreset = config.defaultPreset.get() ?? inferredDefault;
            if (defaultPreset === CUSTOM_PRESET) {
                throw new Error('permission: composed sandbox and approval defaults match no preset; configure defaultPreset explicitly');
            }
            this.resolve(defaultPreset);
            this.defaultSettings = () => {
                const defaultPreset = config.defaultPreset.get() ?? inferredDefault;
                if (!Object.hasOwn(this.presets, defaultPreset))
                    throw new Error(`permission: unknown default preset "${defaultPreset}"`);
                return { defaultPreset };
            };
        }
        async [Service.init]() {
            const ctx = this.ctx;
            ctx.on('agent/created', ({ agent }) => {
                this.pinInitialPermission(agent.session);
            }, { prepend: true });
            const selectionSchema = zod.object({
                currentValue: zod.string().min(1),
            });
            this.permissionProjectionHandle = await ctx.sessionProjections.register({
                key: 'permissions',
                stateVersion: 2,
                stateSchema: permissionStateSchema,
                init: () => ({ ...EMPTY_KNOBS, seeded: false }),
                apply: applyPermissionEvent,
                wire: { viewSchema: selectionSchema, view: state => ({ currentValue: this.derive(state) }) },
            });
            for (const agent of ctx.agents.list()) {
                this.pinInitialPermission(agent.session);
            }
            // The /permission command: the one write path a web client uses (the
            // popup contribution submits the picked preset as this line). The child
            // activates only when a command registry is composed.
            ctx.inject(['commands'], (commandCtx) => {
                commandCtx.commands.register({
                    definitionId: brandString('@deepseek-ai/dsh-permission-presets'),
                    name: 'permission',
                    description: 'Switch the permission preset (sandbox mode + approval policy)',
                    input: { hint: '<preset>' },
                    // No settlement text labels its value with this command's own name: a
                    // surface that renders `name · text` (the web command row) would
                    // otherwise read `permission · Permission preset: workspace-write.`
                    handler: ({ agent, rawInput }) => {
                        const name = rawInput.trim();
                        if (name === '') {
                            return { kind: 'success', text: `current preset ${this.current(agent.session)} (available: ${this.names.join(', ')})` };
                        }
                        if (!this.names.includes(name)) {
                            return { kind: 'error', text: `unknown preset "${name}" (available: ${this.names.join(', ')})` };
                        }
                        try {
                            this.apply(agent.session, name, (policy) => { this.ctx.approval.setPolicy(agent, policy); });
                            return { kind: 'success', text: `preset ${name}` };
                        }
                        catch (error) {
                            // The write path is a dispatch (`sandbox/mode`, `approval/policy`),
                            // so a listener veto arrives as an AggregateError; surface the
                            // veto reason instead of the aggregate message.
                            return { kind: 'error', text: failureMessage(error) };
                        }
                    },
                });
            });
        }
        /**
         * The advertised preset names: configured entries in declaration order,
         * followed by Auto while its integration is live.
         * @returns every switchable preset name.
         */
        get names() {
            return [...Object.keys(this.presets), ...(this.autoAdmit === undefined ? [] : [AUTO_PRESET])];
        }
        /**
         * Read the complete process-level catalog exposed to current-session UI.
         * @returns every currently selectable preset in contribution order.
         */
        catalog() {
            return {
                options: this.names.map(name => this.optionOf(name)),
                defaultOptions: Object.keys(this.presets).map(name => this.optionOf(name)),
                defaultPreset: this.defaultSettings().defaultPreset,
            };
        }
        /**
         * Switch one live Session to another preset, opened as a Remote call so a
         * caller's Session access is decided before any preset is resolved or any
         * knob is written. The call's `session` resource is the Session named by
         * `request.sessionId`, per {@link PermissionPresetSetRequest}; the session
         * controller's resolver names it.
         *
         * The switch appends `permission/preset` and the changed knob events to the
         * Session log, so persisted-only Sessions are refused: they have no live log
         * to append to.
         * @param request - live target Session and the preset name to switch to.
         * @returns the Session's current selection after the switch, read the way
         * the client reads it: the recorded preset while its bundle still matches,
         * otherwise the first preset whose bundle matches, otherwise `custom`.
         * @throws {RemoteError} `gateway/bad-request` for an unknown preset name or a
         * Session this process does not hold live; neither call writes.
         */
        setPreset(request) {
            return this.switchPreset(request, (session, policy) => { setApprovalPolicy(session, policy); });
        }
        /**
         * Apply one preset switch, letting the caller own the approval write.
         *
         * A Remote parameter cannot carry an Agent, so a caller that holds the
         * target's Agent supplies a setter routing the approval knob through the
         * approval service; that caller then keeps the model-visible policy notice
         * its own switch produces. {@link setPreset} writes the knob directly.
         * @param request - live target Session and the preset name to switch to.
         * @param setApproval - writes the approval policy on the resolved Session.
         * @returns the Session's current selection after the switch.
         * @throws {RemoteError} `gateway/bad-request` for an unknown preset name or a
         * Session this process does not hold live; neither call writes.
         */
        switchPreset(request, setApproval) {
            const session = this.callSession(request.sessionId);
            try {
                this.apply(session, request.preset, (policy) => { setApproval(session, policy); });
            }
            catch (error) {
                throw new RemoteError('gateway/bad-request', failureMessage(error), {}, { cause: error });
            }
            return { currentValue: this.current(session) };
        }
        /**
         * Read the live Session one Remote call names.
         * @param sessionId - id carried by the request.
         * @returns the live Session.
         * @throws {RemoteError} `gateway/bad-request` when no live Session carries the id.
         */
        callSession(sessionId) {
            const session = this.ctx.sessions.get(sessionId);
            if (session === undefined) {
                throw new RemoteError('gateway/bad-request', `permission: no live session "${sessionId}"`, {});
            }
            return session;
        }
        /**
         * Publish the fixed current-session Auto preset for the calling
         * integration's effect lifetime.
         * @param admit - synchronous gate run before live Auto selection or restore.
         * @returns the async effect disposer that removes Auto.
         */
        registerAuto(admit) {
            return this.ctx.effect(() => {
                if (this.autoAdmit !== undefined)
                    throw new Error('permission: preset "auto" is already registered');
                this.autoAdmit = admit;
                this.emitCatalogChanged();
                return () => {
                    this.autoAdmit = undefined;
                    this.emitCatalogChanged();
                };
            }, 'permissionPresets.registerAuto()');
        }
        /**
         * The preset currently selected as the default for future sessions.
         * @returns the resolved settings value, or the composition default without
         * a mounted settings provider.
         */
        get defaultPreset() {
            return this.defaultSettings().defaultPreset;
        }
        permissionState(session) {
            if (this.permissionProjectionHandle === undefined) {
                throw new Error('permission: presets are not ready; await plugin activation before creating or restoring a session');
            }
            return this.permissionProjectionHandle.stateOf(session);
        }
        /**
         * Resolve the preset matching the effective knob values. A still-matching
         * last selection wins shared-bundle ties, and a still-selected Auto also
         * matches the `never` approval policy; otherwise the first configured
         * match wins. Returns
         * {@link CUSTOM_PRESET} when no available preset matches.
         * @param session - the session whose knob state is read.
         * @returns the effective preset name, or `custom` when nothing matches.
         */
        current(session) {
            return this.derive(this.permissionState(session));
        }
        /** Resolve the preset for one folded knob state (the shared mathematics of `current` and the projection unit). */
        derive(state) {
            const sandbox = state.sandbox ?? this.ctx.shell.sandboxMode;
            const approval = state.approval ?? this.ctx.approval.config.policy ?? 'ask';
            const matches = (spec) => spec.sandbox === sandbox && spec.approval === approval;
            if (state.preset !== null) {
                const spec = this.specOf(state.preset);
                if (spec !== undefined && matches(spec))
                    return state.preset;
                if (state.preset === AUTO_PRESET && spec?.sandbox === sandbox && approval === 'never')
                    return AUTO_PRESET;
            }
            for (const [name, spec] of Object.entries(this.presets)) {
                if (matches(spec))
                    return name;
            }
            return CUSTOM_PRESET;
        }
        /**
         * Resolve an available preset's knob bundle.
         * @param name - the preset name to resolve.
         * @returns the configured bundle.
         * @throws when `name` is neither configured nor the currently live Auto preset.
         */
        resolve(name) {
            const spec = this.specOf(name);
            if (spec === undefined) {
                throw new Error(`permission: unknown preset "${name}" (known: ${this.names.join(', ')})`);
            }
            return spec;
        }
        /**
         * Build the client option for an available preset or {@link CUSTOM_PRESET}.
         * A missing label falls back to the preset key.
         * @param name - a configured preset key, live `auto`, or `custom`.
         * @returns the option a client renders.
         * @throws when `name` is neither a configured preset, live `auto`, nor `custom`.
         */
        optionOf(name) {
            if (name === CUSTOM_PRESET) {
                return { value: CUSTOM_PRESET, name: 'Custom', description: 'Current sandbox and approval settings do not match a preset.' };
            }
            const spec = this.resolve(name);
            return { value: name, name: spec.name ?? name, ...spec.description !== undefined ? { description: spec.description } : {} };
        }
        /**
         * Record a changed preset, then update each changed knob through its own
         * setter. Selecting the effective preset again appends nothing.
         * @param session - the session the switch belongs to.
         * @param name - the preset to switch to; unknown names throw.
         */
        set(session, name) {
            this.apply(session, name, (policy) => { setApprovalPolicy(session, policy); });
        }
        /** Apply one preset through its durable identity and canonical knob setters. */
        apply(session, name, setApproval) {
            const spec = this.resolve(name);
            if (name === AUTO_PRESET)
                this.autoAdmit?.();
            const current = this.current(session);
            const knobs = this.permissionState(session);
            const updateKnobs = () => {
                if (spec.sandbox !== (knobs.sandbox ?? this.ctx.shell.sandboxMode)) {
                    setSandboxMode(session, spec.sandbox);
                }
                if (spec.approval !== (knobs.approval ?? this.ctx.approval.config.policy ?? 'ask')) {
                    setApproval(spec.approval);
                }
            };
            if (current !== name)
                session.append('permission/preset', { preset: name });
            updateKnobs();
        }
        /**
         * Fill every missing permission fact during Agent creation. A
         * genuinely fresh session uses the current user default; seeded or partially
         * initialized sessions preserve their effective knob values and only gain
         * the missing durable facts. A stored Auto identity requires its live
         * integration and passes its admission check before
         * creation completes. Creation while the permission reader is still registering
         * fails so the publishing caller can roll back.
         */
        pinInitialPermission(session) {
            const state = this.permissionState(session);
            const { preset, sandbox, approval, seeded } = state;
            if (preset === AUTO_PRESET) {
                if (this.autoAdmit === undefined) {
                    throw new Error('permission: cannot restore preset "auto" without its active integration');
                }
                this.autoAdmit();
            }
            if (preset === null && sandbox === null && approval === null && !seeded) {
                const name = this.defaultPreset;
                const spec = this.resolve(name);
                session.append('permission/preset', { preset: name });
                setSandboxMode(session, spec.sandbox);
                setApprovalPolicy(session, spec.approval);
                return;
            }
            const effective = this.derive(state);
            if (preset === null && effective !== CUSTOM_PRESET) {
                session.append('permission/preset', { preset: effective });
            }
            if (sandbox === null) {
                setSandboxMode(session, this.ctx.shell.sandboxMode);
            }
            if (approval === null) {
                setApprovalPolicy(session, this.ctx.approval.config.policy ?? 'ask');
            }
        }
        /** Publish a non-vetoing payload-free catalog invalidation. */
        emitCatalogChanged() {
            for (const listener of this.ctx.events.dispatch('emit', ['permission-presets/catalog-changed'])) {
                try {
                    const returned = listener();
                    if (returned != null && typeof returned.then === 'function') {
                        void Promise.resolve(returned).catch((error) => {
                            this.ctx.logger.warn(`permission: catalog-changed listener failed: ${error instanceof Error ? error.message : String(error)}`);
                        });
                    }
                }
                catch (error) {
                    this.ctx.logger.warn(`permission: catalog-changed listener failed: ${error instanceof Error ? error.message : String(error)}`);
                }
            }
        }
        /** Resolve one configured or currently live fixed preset without throwing. */
        specOf(name) {
            return this.presets[name]
                ?? (name === AUTO_PRESET && this.autoAdmit !== undefined ? AUTO_PRESET_SPEC : undefined);
        }
    };
})();
export { PermissionPresetService };
export default PermissionPresetService;
//# sourceMappingURL=index.js.map