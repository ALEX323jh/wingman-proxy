import { ipcMain, type IpcMainInvokeEvent } from 'electron'
import os from 'node:os'
import path from 'node:path'
import type {
  AccountInput,
  DeviceFlowResult,
  DeviceFlowStart,
  IpcResult
} from '../shared/api'
import type {
  Account,
  AccountPublic,
  ModelInfo,
  Quota,
  RequestLog,
  Settings,
  SettingsPublic
} from '../shared/types'
import { WingmanError } from '../shared/errors'
import type { AccountStore } from './store/accounts'
import type { CopilotClient } from './copilot/client'
import type { DeviceFlowService } from './auth/deviceFlow'
import { loadSettings, saveSettings } from './config'
import { generateGatewayKey, toPublicSettings } from './gatewayKey'
import { refreshAccountHealth } from './health'
import type { Logger } from './util/logger'

export interface IpcDeps {
  baseDir: string
  store: Pick<
    AccountStore,
    | 'list'
    | 'get'
    | 'add'
    | 'update'
    | 'rename'
    | 'remove'
    | 'setEnabled'
    | 'setManual'
    | 'importFromCopilotAccounts'
    | 'markStatus'
  >
  client: Pick<CopilotClient, 'models' | 'userQuota'>
  deviceFlow: Pick<DeviceFlowService, 'start' | 'waitForToken'>
  getSettings(): Settings
  setSettings(settings: Settings): void
  getServer(): { port: number } | undefined
  getLogs(): string[]
  getRequests(limit?: number): RequestLog[]
  logger: Pick<Logger, 'warn'>
}

function internalResult<T>(operation: () => Promise<T>): Promise<IpcResult<T>> {
  return operation().then(
    (data) => ({ ok: true, data }),
    (error: unknown) => {
      if (error instanceof WingmanError) {
        return {
          ok: false,
          error: { code: error.code, message: error.message }
        }
      }
      return {
        ok: false,
        error: {
          code: 'INTERNAL_ERROR',
          message: error instanceof Error ? error.message : 'Internal error'
        }
      }
    }
  )
}

function wrap<T, TArgs extends unknown[]>(
  operation: (...args: TArgs) => Promise<T>
): (...args: TArgs) => Promise<IpcResult<T>> {
  return (...args: TArgs) => internalResult(() => operation(...args))
}

function scheduleHealthRefresh(deps: IpcDeps, id?: string): void {
  void refreshAccountHealth(deps, id).catch(() => {
    deps.logger.warn('Account health refresh failed')
  })
}

export function registerIpc(deps: IpcDeps): void {
  ipcMain.handle(
    'accounts:list',
    wrap(async () => deps.store.list())
  )
  ipcMain.handle(
    'accounts:add',
    wrap(async (_event: IpcMainInvokeEvent, input: AccountInput) => {
      const account = await deps.store.add(input)
      scheduleHealthRefresh(deps, account.id)
      return account
    })
  )
  ipcMain.handle(
    'accounts:update',
    wrap(async (_event: IpcMainInvokeEvent, id: string, patch: Partial<AccountInput>) =>
      deps.store.update(id, patch)
    )
  )
  ipcMain.handle(
    'accounts:rename',
    wrap(async (_event: IpcMainInvokeEvent, id: string, name: string) =>
      deps.store.rename(id, name)
    )
  )
  ipcMain.handle(
    'accounts:remove',
    wrap(async (_event: IpcMainInvokeEvent, id: string) => {
      await deps.store.remove(id)
      scheduleHealthRefresh(deps)
    })
  )
  ipcMain.handle(
    'accounts:setEnabled',
    wrap(async (_event: IpcMainInvokeEvent, id: string, enabled: boolean) =>
      deps.store.setEnabled(id, enabled)
    )
  )
  ipcMain.handle(
    'accounts:setManual',
    wrap(async (_event: IpcMainInvokeEvent, id: string, manual: boolean) =>
      deps.store.setManual(id, manual)
    )
  )
  ipcMain.handle(
    'accounts:import',
    wrap(async () => {
      const result = await deps.store.importFromCopilotAccounts(
        path.join(os.homedir(), '.config', 'copilot-accounts.json')
      )
      scheduleHealthRefresh(deps)
      return result
    })
  )
  ipcMain.handle(
    'accounts:test',
    wrap(async (
      _event: IpcMainInvokeEvent,
      id: string
    ): Promise<{ quota: Quota; models: string[] }> => {
      const account = await deps.store.get(id)
      if (!account) {
        throw new WingmanError('NOT_FOUND', `Account ${id} not found`, 404)
      }
      const results = await refreshAccountHealth(deps, id)
      const result = results.get(id)
      if (!result) {
        throw new WingmanError('UPSTREAM_ERROR', 'Account health check failed', 502)
      }
      return result
    })
  )

  ipcMain.handle(
    'settings:get',
    wrap(async () => toPublicSettings(deps.getSettings()))
  )
  ipcMain.handle(
    'settings:set',
    wrap(async (
      _event: IpcMainInvokeEvent,
      input: Omit<Settings, 'gatewayKey'>
    ): Promise<{ settings: SettingsPublic; restartRequired: boolean }> => {
      const current = deps.getSettings()
      const next: Settings = {
        ...current,
        port: input.port,
        host: '127.0.0.1',
        defaultModel: input.defaultModel,
        theme: input.theme,
        startWithWindows: input.startWithWindows,
        router: input.router
      }
      await saveSettings(deps.baseDir, next)
      const loaded = await loadSettings(deps.baseDir)
      deps.setSettings(loaded)
      return {
        settings: toPublicSettings(loaded),
        restartRequired: loaded.port !== current.port
      }
    })
  )
  ipcMain.handle(
    'settings:revealGatewayKey',
    wrap(async () => {
      const key = deps.getSettings().gatewayKey
      if (key === undefined) {
        throw new WingmanError('INTERNAL_ERROR', 'Gateway key is not configured', 500)
      }
      return key
    })
  )
  ipcMain.handle(
    'settings:regenerateGatewayKey',
    wrap(async () => {
      const updated: Settings = {
        ...deps.getSettings(),
        gatewayKey: generateGatewayKey()
      }
      await saveSettings(deps.baseDir, updated)
      const loaded = await loadSettings(deps.baseDir)
      deps.setSettings(loaded)
      return toPublicSettings(loaded)
    })
  )

  ipcMain.handle(
    'status:get',
    wrap(async (): Promise<{ running: boolean; port: number; accounts: AccountPublic[] }> => {
      const server = deps.getServer()
      return {
        running: Boolean(server),
        port: server?.port ?? deps.getSettings().port,
        accounts: await deps.store.list()
      }
    })
  )
  ipcMain.handle(
    'logs:recent',
    wrap(async () => deps.getLogs())
  )
  ipcMain.handle(
    'logs:requests',
    wrap(async (_event: IpcMainInvokeEvent, limit?: number) => {
      const validated =
        typeof limit === 'number' && Number.isInteger(limit) && limit > 0
          ? Math.min(limit, 500)
          : 200
      return deps.getRequests(validated)
    })
  )

  ipcMain.handle(
    'auth:start',
    wrap(async (): Promise<DeviceFlowStart> => deps.deviceFlow.start())
  )
  ipcMain.handle(
    'auth:wait',
    wrap(async (
      _event: IpcMainInvokeEvent,
      start: DeviceFlowStart
    ): Promise<DeviceFlowResult> =>
      deps.deviceFlow.waitForToken(start)
    )
  )

  ipcMain.handle(
    'models:list',
    wrap(async (
      _event: IpcMainInvokeEvent,
      accountId: string
    ): Promise<ModelInfo[]> => {
      const account: Account | undefined = await deps.store.get(accountId)
      if (!account) {
        throw new WingmanError('NOT_FOUND', `Account ${accountId} not found`, 404)
      }
      return deps.client.models(account.token)
    })
  )
}
