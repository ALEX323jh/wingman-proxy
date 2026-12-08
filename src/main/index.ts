import { app, BrowserWindow, dialog, Menu, nativeImage, safeStorage, Tray } from 'electron'
import os from 'node:os'
import path from 'node:path'
import { loadSettings, saveSettings } from './config'
import { generateGatewayKey } from './gatewayKey'
import { refreshAccountHealth } from './health'
import { DeviceFlowService } from './auth/deviceFlow'
import { CopilotClient } from './copilot/client'
import { CopilotTokenService } from './copilot/token'
import { Ledger } from './router/ledger'
import { Router } from './router/router'
import { startServer, type RunningServer } from './server'
import { AccountStore } from './store/accounts'
import { createLogger } from './util/logger'
import { registerIpc } from './ipc'

app.setName('Wingman')
app.setPath('userData', path.join(app.getPath('appData'), 'Wingman'))

let tray: Tray | null = null
let isQuitting = false

const gotLock = app.requestSingleInstanceLock()

if (!gotLock) {
  app.quit()
} else {
  const baseDir = app.getPath('userData')
  let mainWindow: BrowserWindow | null = null
  let running: RunningServer | null = null
  let serverCloseStarted = false

  const showError = (error: unknown): void => {
    dialog.showErrorBox(
      'Wingman',
      error instanceof Error ? error.message : 'An unexpected error occurred'
    )
  }

  const createWindow = (): void => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.focus()
      return
    }

    const window = new BrowserWindow({
      width: 1200,
      height: 800,
      minWidth: 900,
      minHeight: 600,
      backgroundColor: '#0f1115',
      autoHideMenuBar: true,
      show: false,
      webPreferences: {
        preload: path.join(__dirname, '../preload/index.mjs'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false
      }
    })
    mainWindow = window

    window.on('close', (event) => {
      if (!isQuitting) {
        event.preventDefault()
        window.hide()
      }
    })
    window.once('ready-to-show', () => window.show())
    window.on('closed', () => {
      if (mainWindow === window) mainWindow = null
    })

    if (process.env.ELECTRON_RENDERER_URL) {
      void window.loadURL(process.env.ELECTRON_RENDERER_URL)
    } else {
      void window.loadFile(path.join(__dirname, '../renderer/index.html'))
    }
  }

  const showWindow = (): void => {
    if (!mainWindow) {
      createWindow()
      return
    }

    mainWindow.show()
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.focus()
  }

  const createTray = async (port: number): Promise<void> => {
    const iconPath = app.isPackaged
      ? path.join(process.resourcesPath, 'icon.ico')
      : path.join(__dirname, '../../build/icon.ico')
    let image = nativeImage.createFromPath(iconPath)
    if (image.isEmpty()) {
      console.warn(`Tray icon not found at ${iconPath}; using the application icon`)
      image = await app.getFileIcon(process.execPath)
    }

    tray = new Tray(image)
    tray.setToolTip(`Wingman - API on port ${port}`)
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: 'Show Wingman', click: showWindow },
        { type: 'separator' },
        {
          label: 'Quit Wingman',
          click: () => {
            isQuitting = true
            app.quit()
          }
        }
      ])
    )
    tray.on('click', showWindow)
    tray.on('double-click', showWindow)
  }

  app.on('second-instance', () => {
    showWindow()
  })

  app.on('window-all-closed', () => {
    if (process.platform === 'darwin') app.quit()
  })

  app.on('activate', () => {
    showWindow()
  })

  app.on('before-quit', (event) => {
    isQuitting = true
    if (!running || serverCloseStarted) return

    event.preventDefault()
    serverCloseStarted = true
    const server = running
    void server.close().then(
      () => {
        running = null
        app.quit()
      },
      (error: unknown) => {
        showError(error)
        running = null
        app.quit()
      }
    )
  })

  app.on('will-quit', () => {
    tray?.destroy()
    tray = null
  })

  void app.whenReady().then(async () => {
    try {
      let settings = await loadSettings(baseDir)
      if (!settings.gatewayKey) {
        settings = { ...settings, gatewayKey: generateGatewayKey() }
        await saveSettings(baseDir, settings)
      }
      if (!safeStorage.isEncryptionAvailable()) {
        dialog.showErrorBox('Wingman', 'Secure storage is not available')
        app.quit()
        return
      }

      const cipher = {
        encrypt: (plain: string) => safeStorage.encryptString(plain).toString('base64'),
        decrypt: (encrypted: string) =>
          safeStorage.decryptString(Buffer.from(encrypted, 'base64'))
      }
      const store = new AccountStore({ baseDir, cipher })
      const logBuffer: string[] = []
      const logger = createLogger({
        sink: (line) => {
          logBuffer.push(line)
          if (logBuffer.length > 500) logBuffer.shift()
          console.log(line)
        }
      })
      const deviceFlow = new DeviceFlowService({ logger })
      const tokenService = new CopilotTokenService({ logger })
      const client = new CopilotClient({ tokenService, logger })
      const ledger = new Ledger()
      const router = new Router({
        accounts: store,
        client,
        ledger,
        strategy: settings.router.strategy,
        sticky: settings.router.sticky,
        cooldownMs: settings.router.cooldownMs,
        thresholdPercent: settings.router.thresholdPercent,
        logger
      })

      try {
        const existing = await store.list()
        if (existing.length === 0) {
          const result = await store.importFromCopilotAccounts(
            path.join(os.homedir(), '.config', 'copilot-accounts.json')
          )
          logger.info('Imported existing accounts', result)
        }
      } catch (error) {
        logger.warn('Could not import existing accounts', {
          message: error instanceof Error ? error.message : 'Unknown error'
        })
      }

      try {
        running = await startServer({
          accounts: store,
          router,
          client,
          settings,
          logger
        })
      } catch (error) {
        showError(error)
        app.quit()
        return
      }

      await createTray(running.port)

      registerIpc({
        store,
        client,
        deviceFlow,
        baseDir,
        getSettings: () => settings,
        setSettings: (next) => {
          settings = next
        },
        getServer: () => running ?? undefined,
        getLogs: () => [...logBuffer],
        getRequests: (limit) =>
          running?.requestLog.list(limit ?? 200) ?? [],
        logger
      })

      if (process.platform === 'win32') {
        app.setLoginItemSettings({ openAtLogin: settings.startWithWindows })
      }
      createWindow()
      void refreshAccountHealth({ store, client, logger }).catch(() => {
        logger.warn('Account health refresh failed')
      })
    } catch (error) {
      showError(error)
      app.quit()
    }
  })
}
