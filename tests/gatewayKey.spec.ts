import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS } from '../src/main/config'
import { generateGatewayKey, toPublicSettings } from '../src/main/gatewayKey'

describe('gateway key', () => {
  it('generates the required prefix and 32-character random component', () => {
    const key = generateGatewayKey()

    expect(key).toMatch(/^wingman-[A-Za-z0-9_-]{32}$/)
    expect(key.slice('wingman-'.length)).toHaveLength(32)
  })

  it('detects legacy keys without exposing either key in public settings', () => {
    const legacyKey = 'legacy-secret'
    const settings = toPublicSettings({ ...DEFAULT_SETTINGS, gatewayKey: legacyKey })

    expect(settings).toMatchObject({
      hasGatewayKey: true,
      gatewayKeyLegacy: true
    })
    expect(settings).not.toHaveProperty('gatewayKey')
    expect(JSON.stringify(settings)).not.toContain(legacyKey)
  })

  it('exposes only the safe key hint for generated keys', () => {
    const settings = toPublicSettings({
      ...DEFAULT_SETTINGS,
      gatewayKey: generateGatewayKey()
    })

    expect(settings).toMatchObject({
      hasGatewayKey: true,
      gatewayKeyLegacy: false,
      gatewayKeyHint: 'wingman-'
    })
    expect(settings).not.toHaveProperty('gatewayKey')
  })

  it('treats an empty key as absent', () => {
    const settings = toPublicSettings({ ...DEFAULT_SETTINGS, gatewayKey: '' })

    expect(settings).toMatchObject({
      hasGatewayKey: false,
      gatewayKeyLegacy: false
    })
    expect(settings).not.toHaveProperty('gatewayKeyHint')
    expect(settings).not.toHaveProperty('gatewayKey')
  })
})
