/** Real CUA registration with an isolated fixture at the native byte-stream boundary. */
import { CuaConfig, installCua } from '@deepseek-ai/dsh-cua'
import { registerCuaTargetNames } from '@deepseek-ai/dsh-cua/target-names'
import { COMMON_GUIDANCE, PLATFORM_INPUT_NOTES } from '@deepseek-ai/dsh-cua/guidance'
import { createNativeFixture } from './native-channel.mjs'

export const name = 'cua-run-code-fixture'
export const inject = ['computerUse', 'tools', 'systemPrompt', 'subprocess', 'agents', 'sessionProjections']
export const Config = CuaConfig

/** @param {import('@deepseek-ai/cordis').Context} ctx @param {import('@deepseek-ai/dsh-cua').CuaConfig} config */
export async function apply(ctx, config) {
  await installFixture(ctx, config, createNativeFixture())
}

/**
 * @param {import('@deepseek-ai/cordis').Context} ctx - Provider scope.
 * @param {import('@deepseek-ai/dsh-cua').CuaConfig} config - CUA provider options.
 * @param {ReturnType<typeof createNativeFixture>} fixture - Native request receiver for this scenario.
 * @returns {Promise<void>} Completion once the target-name projection is registered and CUA is installed.
 */
export async function installFixture(ctx, config, fixture) {
  await registerCuaTargetNames(ctx)
  installCua(ctx, config, {
    helperPath: process.execPath,
    heldInputState: true,
    createChannel: fixture.createChannel,
    getGuidance: () => COMMON_GUIDANCE.replace(PLATFORM_INPUT_NOTES, ''),
    capabilities: { platform: 'macos', methods: ['getCapabilities', 'getApp', 'getState', 'click', 'screenshot', 'sendKeyEvent', 'toggleMouse'],
      appLevelAccessibility: true, keyboard: ['app'], browser: false, coordinateSpace: 'screenshot-pixels' },
    permissionParameters: (_method, permission, locale) => ({ permission, locale }),
  })
}
