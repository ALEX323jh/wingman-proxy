import { Readable } from 'node:stream'
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify'
import { WingmanError } from '../../shared/errors'
import type { ChatCompletionChunk, ChatCompletionRequest } from '../../shared/protocol'
import { isRecord } from '../../shared/protocol'
import {
  assembleChatResponse,
  chatToResponses,
  isResponsesRequest,
  ResponsesStreamTranslator,
  responsesToChat
} from '../translate/responses'
import type { CopilotClient } from '../copilot/client'
import type { Router, Selection } from '../router/router'
import type { Logger } from '../util/logger'
import { RequestLogBuffer } from './requestLog'

export interface ResponsesServerDeps {
  router: Pick<Router, 'select' | 'report429' | 'reportSuccess' | 'recordRequest'>
  client: Pick<CopilotClient, 'chatCompletionsStream'>
  gatewayKey?: string
  logger?: Logger
  now?: () => number
  maxAttempts?: number
  requestLog?: RequestLogBuffer
}

const endpoint = '/v1/responses'

function authenticationError(reply: FastifyReply): FastifyReply {
  return reply.code(401).send({
    error: { type: 'authentication_error', message: 'Invalid gateway key' }
  })
}

function errorType(error: WingmanError): string {
  if (error.code === 'BAD_REQUEST') return 'invalid_request_error'
  if (error.code === 'UNAUTHORIZED') return 'authentication_error'
  if (error.code === 'RATE_LIMITED') return 'rate_limit_error'
  return 'api_error'
}

function wingmanErrorResponse(error: WingmanError) {
  return {
    error: {
      type: errorType(error),
      message: error.message,
      code: error.code
    }
  }
}

function recordFailure(
  deps: ResponsesServerDeps,
  model: string,
  startedAt: number,
  status: number,
  code?: string,
  selection?: Selection
): void {
  deps.requestLog?.record({
    endpoint,
    model,
    ...(selection
      ? { accountId: selection.account.id, accountName: selection.account.name }
      : {}),
    status,
    latencyMs: Math.max(0, (deps.now ?? Date.now)() - startedAt),
    ...(code ? { errorCode: code } : {})
  })
}

function isRetryable(error: unknown): error is WingmanError {
  return error instanceof WingmanError &&
    (error.code === 'RATE_LIMITED' ||
      error.code === 'UNAUTHORIZED' ||
      error.code === 'UPSTREAM_ERROR' ||
      error.code === 'BAD_REQUEST')
}

function serializeEvent(event: { type: string; [key: string]: unknown }): string {
  return `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`
}

export function registerResponsesRoutes(app: FastifyInstance, deps: ResponsesServerDeps): void {
  const now = deps.now ?? Date.now
  const maxAttempts = deps.maxAttempts ?? 3
  const authenticate = (request: FastifyRequest, reply: FastifyReply, done: () => void): void => {
    if (!deps.gatewayKey) {
      done()
      return
    }
    const authorization = request.headers.authorization
    const bearer =
      typeof authorization === 'string' && authorization.startsWith('Bearer ')
        ? authorization.slice('Bearer '.length)
        : undefined
    const apiKey = typeof request.headers['x-api-key'] === 'string'
      ? request.headers['x-api-key']
      : undefined
    if (bearer === deps.gatewayKey || apiKey === deps.gatewayKey) {
      done()
      return
    }
    void authenticationError(reply)
  }

  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof WingmanError) {
      reply.code(error.httpStatus).send(wingmanErrorResponse(error))
      return
    }
    deps.logger?.error('Responses request failed')
    reply.code(500).send({ error: { type: 'api_error', message: 'Internal error' } })
  })

  app.post(endpoint, { preHandler: authenticate }, async (request, reply) => {
    const startedAt = now()
    if (!isResponsesRequest(request.body)) {
      const model =
        isRecord(request.body) && 'model' in request.body ? String(request.body.model) : ''
      recordFailure(deps, model, startedAt, 400, 'BAD_REQUEST')
      return reply.code(400).send({
        error: { type: 'invalid_request_error', message: 'Invalid request body' }
      })
    }

    const body = request.body
    let chatRequest: ChatCompletionRequest
    try {
      chatRequest = responsesToChat(body)
    } catch (error) {
      if (!(error instanceof WingmanError)) throw error
      recordFailure(deps, body.model, startedAt, error.httpStatus, error.code)
      return reply.code(error.httpStatus).send(wingmanErrorResponse(error))
    }

    const excluded: string[] = []
    let lastRateLimit: WingmanError | undefined
    let lastFailureStatus = 503
    let lastFailureCode: string | undefined
    let finalSelection: Selection | undefined

    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      let selection: Selection
      try {
        selection = await deps.router.select({ excludeAccountIds: excluded })
      } catch (error) {
        if (error instanceof WingmanError && error.code === 'ALL_ACCOUNTS_EXHAUSTED') break
        if (error instanceof WingmanError && error.code === 'RATE_LIMITED') {
          lastRateLimit = error
          lastFailureStatus = 429
          lastFailureCode = error.code
          continue
        }
        throw error
      }

      const generator = deps.client.chatCompletionsStream(selection.account.token, chatRequest)
      if (body.stream === true) {
        let firstChunk: ChatCompletionChunk
        try {
          const first = await generator.next()
          if (first.done) {
            throw new WingmanError(
              'UPSTREAM_ERROR',
              'Copilot chat stream returned no chunks',
              502
            )
          }
          firstChunk = first.value
        } catch (error) {
          if (!isRetryable(error)) throw error
          finalSelection = selection
          lastFailureCode = error.code
          lastFailureStatus = error.code === 'RATE_LIMITED' ? 429 : 503
          if (error.code === 'RATE_LIMITED') {
            lastRateLimit = error
            deps.router.report429(selection.account.id)
          }
          excluded.push(selection.account.id)
          continue
        }

        deps.router.reportSuccess(selection.account.id)
        reply.raw.setHeader('Content-Type', 'text/event-stream')
        reply.raw.setHeader('Cache-Control', 'no-cache')
        reply.raw.setHeader('Connection', 'keep-alive')
        reply.raw.setHeader('X-Accel-Buffering', 'no')
        const stream = (async function* () {
          const translator = new ResponsesStreamTranslator(body, { now })
          for (const event of translator.start()) yield serializeEvent(event)
          for (const event of translator.push(firstChunk)) yield serializeEvent(event)
          try {
            for await (const chunk of generator) {
              for (const event of translator.push(chunk)) yield serializeEvent(event)
            }
            for (const event of translator.end()) yield serializeEvent(event)
            deps.router.recordRequest(selection.account.id)
            deps.requestLog?.record({
              endpoint,
              model: body.model,
              accountId: selection.account.id,
              accountName: selection.account.name,
              status: 200,
              latencyMs: Math.max(0, now() - startedAt)
            })
          } catch (error) {
            if (error instanceof WingmanError && error.code === 'RATE_LIMITED') {
              deps.router.report429(selection.account.id)
            }
            recordFailure(
              deps,
              body.model,
              startedAt,
              error instanceof WingmanError && error.code === 'RATE_LIMITED' ? 429 : 502,
              error instanceof WingmanError ? error.code : 'UPSTREAM_ERROR',
              selection
            )
            yield serializeEvent(translator.error(error))
          }
        })()
        return reply.send(Readable.from(stream))
      }

      try {
        const chunks: ChatCompletionChunk[] = []
        for await (const chunk of generator) chunks.push(chunk)
        deps.router.reportSuccess(selection.account.id)
        const chatResponse = assembleChatResponse(chatRequest, chunks, now())
        const response = chatToResponses(body, chatResponse, { now })
        deps.router.recordRequest(selection.account.id)
        deps.requestLog?.record({
          endpoint,
          model: body.model,
          accountId: selection.account.id,
          accountName: selection.account.name,
          status: 200,
          latencyMs: Math.max(0, now() - startedAt)
        })
        return reply.send(response)
      } catch (error) {
        if (!isRetryable(error)) throw error
        finalSelection = selection
        lastFailureCode = error.code
        lastFailureStatus = error.code === 'RATE_LIMITED' ? 429 : 503
        if (error.code === 'RATE_LIMITED') {
          lastRateLimit = error
          deps.router.report429(selection.account.id)
        }
        excluded.push(selection.account.id)
      }
    }

    if (lastRateLimit) {
      recordFailure(deps, body.model, startedAt, 429, lastFailureCode, finalSelection)
      return reply.code(429).send({
        error: { type: 'rate_limit_error', message: lastRateLimit.message }
      })
    }
    recordFailure(deps, body.model, startedAt, lastFailureStatus, lastFailureCode, finalSelection)
    return reply.code(503).send({
      error: { type: 'api_error', message: 'All Copilot accounts failed' }
    })
  })
}

export function createResponsesServer(deps: ResponsesServerDeps): FastifyInstance {
  const app = Fastify()
  registerResponsesRoutes(app, deps)
  return app
}
