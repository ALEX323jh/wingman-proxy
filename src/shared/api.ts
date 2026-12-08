import type {
  AccountPublic,
  ModelInfo,
  Quota,
  RequestLog,
  Settings,
  SettingsPublic
} from './types'

export type IpcResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: { code: string; message: string } }

export interface AccountInput {
  name: string
  token: string
  priority?: number
  manual?: boolean
  thresholdPercent?: number
  login?: string
}

export interface DeviceFlowStart {
  deviceCode: string
  userCode: string
  verificationUri: string
  expiresIn: number
  interval: number
}

export interface DeviceFlowResult {
  token: string
  tokenType: string
  scope: string
  login?: string
}

export interface WingmanApi {
  accounts: {
    list(): Promise<IpcResult<AccountPublic[]>>
    add(input: AccountInput): Promise<IpcResult<AccountPublic>>
    update(id: string, patch: Partial<AccountInput>): Promise<IpcResult<AccountPublic>>
    rename(id: string, name: string): Promise<IpcResult<AccountPublic>>
    remove(id: string): Promise<IpcResult<void>>
    setEnabled(id: string, enabled: boolean): Promise<IpcResult<AccountPublic>>
    setManual(id: string, manual: boolean): Promise<IpcResult<AccountPublic>>
    import(): Promise<IpcResult<{ imported: number; skipped: number }>>
    test(id: string): Promise<IpcResult<{ quota: Quota; models: string[] }>>
  }
  settings: {
    get(): Promise<IpcResult<SettingsPublic>>
    set(
      settings: Omit<Settings, 'gatewayKey'>
    ): Promise<IpcResult<{ settings: SettingsPublic; restartRequired: boolean }>>
    revealGatewayKey(): Promise<IpcResult<string>>
    regenerateGatewayKey(): Promise<IpcResult<SettingsPublic>>
  }
  status: { get(): Promise<IpcResult<{ running: boolean; port: number; accounts: AccountPublic[] }>> }
  logs: {
    recent(): Promise<IpcResult<string[]>>
    requests(limit?: number): Promise<IpcResult<RequestLog[]>>
  }
  auth: {
    start(): Promise<IpcResult<DeviceFlowStart>>
    wait(start: DeviceFlowStart): Promise<IpcResult<DeviceFlowResult>>
  }
  models: { list(accountId: string): Promise<IpcResult<ModelInfo[]>> }
}
