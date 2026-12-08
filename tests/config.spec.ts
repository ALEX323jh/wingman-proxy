import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  DEFAULT_SETTINGS,
  loadSettings,
  saveSettings,
  settingsPath
} from '../src/main/config'

const temporaryDirectories: string[] = []

async function createTempDirectory(): Promise<string> {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'wingman-config-'))
  temporaryDirectories.push(directory)
  return directory
}

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true })))
})

describe('settings config', () => {
  it('uses defaults when the settings file is missing or invalid', async () => {
    const directory = await createTempDirectory()

    expect(await loadSettings(directory)).toEqual(DEFAULT_SETTINGS)

    await writeFile(settingsPath(directory), '{invalid json', 'utf8')
    expect(await loadSettings(directory)).toEqual(DEFAULT_SETTINGS)
  })

  it('deep-merges stored settings and normalizes invalid values', async () => {
    const directory = await createTempDirectory()
    await writeFile(
      settingsPath(directory),
      JSON.stringify({
        port: 70000,
        theme: 'light',
        router: { strategy: 'priority', thresholdPercent: 101 }
      }),
      'utf8'
    )

    expect(await loadSettings(directory)).toEqual({
      ...DEFAULT_SETTINGS,
      theme: 'light',
      router: {
        ...DEFAULT_SETTINGS.router,
        strategy: 'priority'
      }
    })
  })

  it('ignores the removed monthly token budget in legacy settings', async () => {
    const directory = await createTempDirectory()
    await writeFile(
      settingsPath(directory),
      JSON.stringify({ monthlyTokenBudgetDefault: 9000 }),
      'utf8'
    )

    expect(await loadSettings(directory)).toEqual(DEFAULT_SETTINGS)
  })

  it('saves settings atomically as pretty JSON and loads them back', async () => {
    const directory = await createTempDirectory()
    const settings = {
      ...DEFAULT_SETTINGS,
      port: 4545,
      router: { ...DEFAULT_SETTINGS.router, sticky: false }
    }

    await saveSettings(directory, settings)

    const contents = await readFile(settingsPath(directory), 'utf8')
    expect(contents).toContain('\n  "port": 4545')
    expect(JSON.parse(contents)).toEqual(settings)
    expect(await loadSettings(directory)).toEqual(settings)
  })
})
