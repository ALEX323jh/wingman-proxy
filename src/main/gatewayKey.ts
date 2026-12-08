import { randomBytes } from 'node:crypto'
import type { Settings, SettingsPublic } from '../shared/types'

export function generateGatewayKey(): string {
  return `wingman-${randomBytes(24).toString('base64url')}`
}

export function toPublicSettings(settings: Settings): SettingsPublic {
  const { gatewayKey, ...publicSettings } = settings
  const hasGatewayKey = Boolean(gatewayKey)
  const gatewayKeyLegacy = Boolean(
    gatewayKey && !gatewayKey.startsWith('wingman-')
  )

  return {
    ...publicSettings,
    hasGatewayKey,
    gatewayKeyLegacy,
    ...(hasGatewayKey && !gatewayKeyLegacy
      ? { gatewayKeyHint: 'wingman-' }
      : {})
  }
}
