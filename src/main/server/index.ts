import Fastify, { type FastifyInstance } from 'fastify'
import type { AddressInfo } from 'node:net'
import type { AccountStore } from '../store/accounts'
import type { CopilotClient } from '../copilot/client'
import type { Router } from '../router/router'
import type { Settings } from '../../shared/types'
import type { Logger } from '../util/logger'
import { registerOpenAIRoutes } from './openai'
import { registerAnthropicRoutes } from './anthropic'
import { registerResponsesRoutes } from './responses'
import { RequestLogBuffer } from './requestLog'

export interface ServerDeps {
  accounts: Pick<AccountStore, 'list'>
  router: Router
  client: CopilotClient
  settings: Pick<Settings, 'port' | 'host' | 'gatewayKey'>
  logger?: Logger
  requestLog?: RequestLogBuffer
}

export interface RunningServer {
  app: FastifyInstance
  port: number
  close(): Promise<void>
  requestLog: RequestLogBuffer
}

function isAddressInUse(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === 'EADDRINUSE'
  )
}

export async function startServer(deps: ServerDeps): Promise<RunningServer> {
  const app = Fastify()
  const requestLog = deps.requestLog ?? new RequestLogBuffer()
  registerOpenAIRoutes(app, {
    router: deps.router,
    client: deps.client,
    gatewayKey: deps.settings.gatewayKey,
    logger: deps.logger,
    requestLog
  })
  registerAnthropicRoutes(app, {
    router: deps.router,
    client: deps.client,
    gatewayKey: deps.settings.gatewayKey,
    logger: deps.logger,
    requestLog
  })
  registerResponsesRoutes(app, {
    router: deps.router,
    client: deps.client,
    gatewayKey: deps.settings.gatewayKey,
    logger: deps.logger,
    requestLog
  })

  const configuredPort = deps.settings.port
  let actualPort = configuredPort

  app.get('/healthz', async () => ({
    status: 'ok',
    uptime: process.uptime(),
    port: actualPort
  }))
  app.get('/status', async () => ({
    status: 'ok',
    port: actualPort,
    accounts: await deps.accounts.list()
  }))

  if (configuredPort === 0) {
    await app.listen({ host: deps.settings.host, port: 0 })
  } else {
    let started = false
    for (let port = configuredPort; port <= configuredPort + 5; port += 1) {
      try {
        await app.listen({ host: deps.settings.host, port })
        actualPort = port
        started = true
        break
      } catch (error) {
        if (!isAddressInUse(error)) throw error
      }
    }
    if (!started) throw new Error('Could not find an available server port')
  }

  const address = app.server.address()
  if (address && typeof address !== 'string') {
    actualPort = (address as AddressInfo).port
  }

  return {
    app,
    port: actualPort,
    requestLog,
    close: async () => {
      await app.close()
    }
  }
}
