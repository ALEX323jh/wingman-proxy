import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import type { RouterConfig, Settings } from '../shared/types'

export const DEFAULT_SETTINGS: Settings = {
  port: 4141,
  host: '127.0.0.1',
  defaultModel: 'auto',
  theme: 'dark',
  startWithWindows: false,
  router: {
    strategy: 'least-remaining',
    thresholdPercent: 20,
    sticky: true,
    cooldownMs: 60000
  }
}

export function settingsPath(baseDir: string): string {
  return path.join(baseDir, 'settings.json')
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function validPercent(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100
    ? value
    : fallback
}

function validNonNegative(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : fallback
}

function normalizeSettings(stored: unknown): Settings {
  const source = isRecord(stored) ? stored : {}
  const sourceRouter = isRecord(source.router) ? source.router : {}
  const router = {
    ...DEFAULT_SETTINGS.router,
    ...sourceRouter
  }
  const port = source.port
  const strategy = router.strategy
  const normalizedRouter: RouterConfig = {
    strategy: strategy === 'priority' ? 'priority' : 'least-remaining',
    thresholdPercent: validPercent(
      router.thresholdPercent,
      DEFAULT_SETTINGS.router.thresholdPercent
    ),
    sticky:
      typeof router.sticky === 'boolean' ? router.sticky : DEFAULT_SETTINGS.router.sticky,
    cooldownMs: validNonNegative(router.cooldownMs, DEFAULT_SETTINGS.router.cooldownMs)
  }

  return {
    port:
      typeof port === 'number' && Number.isInteger(port) && port >= 1 && port <= 65535
        ? port
        : DEFAULT_SETTINGS.port,
    host: '127.0.0.1',
    ...(typeof source.gatewayKey === 'string' ? { gatewayKey: source.gatewayKey } : {}),
    defaultModel:
      typeof source.defaultModel === 'string' && source.defaultModel.length > 0
        ? source.defaultModel
        : DEFAULT_SETTINGS.defaultModel,
    theme: source.theme === 'light' ? 'light' : 'dark',
    startWithWindows:
      typeof source.startWithWindows === 'boolean'
        ? source.startWithWindows
        : DEFAULT_SETTINGS.startWithWindows,
    router: normalizedRouter
  }
}

export async function loadSettings(baseDir: string): Promise<Settings> {
  let contents: string
  try {
    contents = await readFile(settingsPath(baseDir), 'utf8')
  } catch (error) {
    if (isRecord(error) && error.code === 'ENOENT') return { ...DEFAULT_SETTINGS, router: { ...DEFAULT_SETTINGS.router } }
    throw error
  }

  try {
    const stored: unknown = JSON.parse(contents)
    return normalizeSettings(stored)
  } catch {
    return { ...DEFAULT_SETTINGS, router: { ...DEFAULT_SETTINGS.router } }
  }
}

export async function saveSettings(baseDir: string, settings: Settings): Promise<void> {
  const target = settingsPath(baseDir)
  const temporary = `${target}.${randomUUID()}.tmp`
  const contents = `${JSON.stringify(settings, null, 2)}\n`

  await mkdir(baseDir, { recursive: true })
  await writeFile(temporary, contents, 'utf8')
  await rename(temporary, target)
}
