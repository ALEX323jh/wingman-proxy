import { contextBridge, ipcRenderer } from 'electron'
import type { WingmanApi } from '../shared/api'

const api: WingmanApi = {
  accounts: {
    list: () => ipcRenderer.invoke('accounts:list'),
    add: (input) => ipcRenderer.invoke('accounts:add', input),
    update: (id, patch) => ipcRenderer.invoke('accounts:update', id, patch),
    rename: (id, name) => ipcRenderer.invoke('accounts:rename', id, name),
    remove: (id) => ipcRenderer.invoke('accounts:remove', id),
    setEnabled: (id, enabled) => ipcRenderer.invoke('accounts:setEnabled', id, enabled),
    setManual: (id, manual) => ipcRenderer.invoke('accounts:setManual', id, manual),
    import: () => ipcRenderer.invoke('accounts:import'),
    test: (id) => ipcRenderer.invoke('accounts:test', id)
  },
  settings: {
    get: () => ipcRenderer.invoke('settings:get'),
    set: (settings) => ipcRenderer.invoke('settings:set', settings),
    revealGatewayKey: () => ipcRenderer.invoke('settings:revealGatewayKey'),
    regenerateGatewayKey: () => ipcRenderer.invoke('settings:regenerateGatewayKey')
  },
  status: {
    get: () => ipcRenderer.invoke('status:get')
  },
  logs: {
    recent: () => ipcRenderer.invoke('logs:recent'),
    requests: (limit) => ipcRenderer.invoke('logs:requests', limit)
  },
  auth: {
    start: () => ipcRenderer.invoke('auth:start'),
    wait: (start) => ipcRenderer.invoke('auth:wait', start)
  },
  models: {
    list: (accountId) => ipcRenderer.invoke('models:list', accountId)
  }
}

contextBridge.exposeInMainWorld('wingman', api)
