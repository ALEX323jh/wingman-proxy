import { Readable } from 'node:stream'
import Fastify, {
  type FastifyInstance,
  type FastifyReply,
  type FastifyRequest
} from 'fastify'
import { WingmanError } from '../../shared/errors'
import {
  isMessagesRequest,
  type ChatCompletionChunk,
  type ChatCompletionRequest,
  type ChatCompletionResponse,
  type ChatMessage,
  type ChatToolCall,
  type MessagesRequest,
  type StreamEvent,
  type Usage
} from '../../shared/protocol'
import { AnthropicStreamTranslator, anthropicToChat, chatToAnthropic } from '../translate/anthropic'
import type { CopilotClient } from '../copilot/client'
import type { Router, Selection } from '../router/router'
import type { Logger } from '../util/logger'
import { RequestLogBuffer } from './requestLog'

export interface AnthropicServerDeps {
  router: Pick<Router, 'select' | 'report429' | 'reportSuccess' | 'recordRequest'>
  client: Pick<CopilotClient, 'chatCompletionsStream'>
  gatewayKey?: string
  logger?: Logger
  now?: () => number
  maxAttempts?: number
  requestLog?: RequestLogBuffer
}

interface StreamToolCall {
  index: number
  id?: string
  type?: 'function'
  function?: {
    name?: string
    arguments?: string
  }
}

function anthropicErrorType(error: WingmanError): string {
  switch (error.code) {
    case 'UNAUTHORIZED':
      return 'authentication_error'
    case 'RATE_LIMITED':
      return 'rate_limit_error'
    case 'BAD_REQUEST':
      return 'invalid_request_error'
    default:
      return 'api_error'
  }
}

function anthropicErrorStatus(error: WingmanError): number {
  switch (error.code) {
    case 'UNAUTHORIZED':
      return 401
    case 'RATE_LIMITED':
      return 429
    case 'BAD_REQUEST':
      return 400
    case 'ALL_ACCOUNTS_EXHAUSTED':
      return 503
    default:
      return 502
  }
}

function sendWingmanError(reply: FastifyReply, error: WingmanError): FastifyReply {
  return reply.code(anthropicErrorStatus(error)).send({
    type: 'error',
    error: {
      type: anthropicErrorType(error),
      message: error.message
    }
  })
}

function generatedId(): string {
  return `chatcmpl-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
}

function assembleChatCompletion(
  request: ChatCompletionRequest,
  chunks: ChatCompletionChunk[],
  now: number
): ChatCompletionResponse {
  const first = chunks[0]
  let content = ''
  let finishReason: string | null = null
  let usage: Usage | undefined
  const toolCalls = new Map<number, ChatToolCall>()

  for (const chunk of chunks) {
    if (chunk.usage) usage = chunk.usage
    for (const choice of chunk.choices) {
      if (choice.finish_reason !== null) finishReason = choice.finish_reason
      if (typeof choice.delta.content === 'string') content += choice.delta.content

      const rawToolCalls = (
        choice.delta as typeof choice.delta & { tool_calls?: StreamToolCall[] }
      ).tool_calls
      if (!rawToolCalls) continue

      for (const rawToolCall of rawToolCalls) {
        const existing = toolCalls.get(rawToolCall.index) ?? {
          id: rawToolCall.id ?? '',
          type: 'function',
          function: {
            name: rawToolCall.function?.name ?? '',
            arguments: ''
          }
        }
        if (rawToolCall.id) existing.id = rawToolCall.id
        if (rawToolCall.function?.name) {
          existing.function.name = rawToolCall.function.name
        }
        if (rawToolCall.function?.arguments) {
          existing.function.arguments += rawToolCall.function.arguments
        }
        toolCalls.set(rawToolCall.index, existing)
      }
    }
  }

  const message: ChatMessage = {
    role: 'assistant',
    content,
    ...(toolCalls.size === 0
      ? {}
      : {
          tool_calls: Array.from(toolCalls.entries())
            .sort(([left], [right]) => left - right)
            .map(([, call]) => call)
        })
  }

  return {
    id: first?.id ?? generatedId(),
    object: 'chat.completion',
    created: first?.created ?? Math.floor(now / 1000),
    model: first?.model ?? request.model,
    choices: [{ index: 0, message, finish_reason: finishReason }],
    ...(usage === undefined ? {} : { usage })
  }
}

function errorEvent(error: unknown): string {
  const message = error instanceof WingmanError ? error.message : 'Stream failed'
  const type = error instanceof WingmanError ? anthropicErrorType(error) : 'api_error'
  const payload = JSON.stringify({ type: 'error', error: { type, message } })
  return `event: error\ndata: ${payload}\n\n`
}

function serializeEvent(event: StreamEvent): string {
  return `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`
}

export function registerAnthropicRoutes(app: FastifyInstance, deps: AnthropicServerDeps): void {
  const now = deps.now ?? Date.now
  const maxAttempts = deps.maxAttempts ?? 3

  const authenticate = (
    request: FastifyRequest,
    reply: FastifyReply,
    done: () => void
  ): void => {
    if (!deps.gatewayKey) {
      done()
      return
    }

    const authorization = request.headers.authorization
    const bearer =
      typeof authorization === 'string' && authorization.startsWith('Bearer ')
        ? authorization.slice('Bearer '.length)
        : undefined
    const apiKey =
      typeof request.headers['x-api-key'] === 'string'
        ? request.headers['x-api-key']
        : undefined

    if (bearer === deps.gatewayKey || apiKey === deps.gatewayKey) {
      done()
      return
    }

    reply.code(401).send({
      type: 'error',
      error: {
        type: 'authentication_error',
        message: 'Invalid gateway key'
      }
    })
  }

  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof WingmanError) {
      sendWingmanError(reply, error)
      return
    }
    deps.logger?.error('Anthropic request failed')
    reply.code(500).send({
      type: 'error',
      error: {
        type: 'api_error',
        message: 'Internal error'
      }
    })
  })

  app.post('/v1/messages/count_tokens', { preHandler: authenticate }, async (request, reply) => {
    const startedAt = now()
    if (!isMessagesRequest(request.body)) {
      deps.requestLog?.record({
        endpoint: '/v1/messages/count_tokens',
        model: typeof request.body === 'object' && request.body !== null && 'model' in request.body
          ? String(request.body.model)
          : '',
        status: 400,
        latencyMs: Math.max(0, now() - startedAt),
        errorCode: 'BAD_REQUEST'
      })
      return reply.code(400).send({
        type: 'error',
        error: {
          type: 'invalid_request_error',
          message: 'Invalid request body'
        }
      })
    }

    const inputTokenEstimate = Math.max(1, Math.ceil(JSON.stringify(request.body).length / 4))
    deps.requestLog?.record({
      endpoint: '/v1/messages/count_tokens',
      model: (request.body as MessagesRequest).model,
      status: 200,
      latencyMs: Math.max(0, now() - startedAt)
    })
    return reply.send({ input_tokens: inputTokenEstimate })
  })

  app.post('/v1/messages', { preHandler: authenticate }, async (request, reply) => {
    const startedAt = now()
    if (!isMessagesRequest(request.body)) {
      deps.requestLog?.record({
        endpoint: '/v1/messages',
        model: typeof request.body === 'object' && request.body !== null && 'model' in request.body
          ? String(request.body.model)
          : '',
        status: 400,
        latencyMs: Math.max(0, now() - startedAt),
        errorCode: 'BAD_REQUEST'
      })
      return reply.code(400).send({
        type: 'error',
        error: {
          type: 'invalid_request_error',
          message: 'Invalid request body'
        }
      })
    }

    const body = request.body as MessagesRequest
    const chat = anthropicToChat(body)
    const excluded: string[] = []
    let lastRateLimit: WingmanError | undefined
    let lastFailureStatus = 503
    let lastFailureCode: string | undefined
    let finalAccount: Selection['account'] | undefined
    let recorded = false

    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      let selection: Selection
      try {
        selection = await deps.router.select({ excludeAccountIds: excluded })
      } catch (error) {
        if (error instanceof WingmanError && error.code === 'ALL_ACCOUNTS_EXHAUSTED') break
        throw error
      }

      const generator = deps.client.chatCompletionsStream(selection.account.token, chat)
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
          if (!(error instanceof WingmanError)) throw error
          if (error.code === 'ALL_ACCOUNTS_EXHAUSTED') break
          if (error.code === 'RATE_LIMITED') {
            lastRateLimit = error
            lastFailureStatus = 429
            lastFailureCode = error.code
            finalAccount = selection.account
            deps.router.report429(selection.account.id)
            excluded.push(selection.account.id)
            continue
          }
          if (
            error.code === 'UNAUTHORIZED' ||
            error.code === 'UPSTREAM_ERROR' ||
            error.code === 'BAD_REQUEST'
          ) {
            finalAccount = selection.account
            lastFailureStatus =
              error.code === 'UPSTREAM_ERROR' ? 502 : 503
            lastFailureCode = error.code
            excluded.push(selection.account.id)
            continue
          }
          throw error
        }

        deps.router.reportSuccess(selection.account.id)
        reply.raw.setHeader('Content-Type', 'text/event-stream')
        reply.raw.setHeader('Cache-Control', 'no-cache')
        reply.raw.setHeader('Connection', 'keep-alive')
        reply.raw.setHeader('X-Accel-Buffering', 'no')

        const stream = (async function* () {
          const translator = new AnthropicStreamTranslator(body.model)
          for (const event of translator.push(firstChunk)) yield serializeEvent(event)

          try {
            for await (const chunk of generator) {
              for (const event of translator.push(chunk)) yield serializeEvent(event)
            }
            for (const event of translator.end()) yield serializeEvent(event)
            if (!recorded) {
              recorded = true
              deps.router.recordRequest(selection.account.id)
              deps.requestLog?.record({
                endpoint: '/v1/messages',
                model: body.model,
                accountId: selection.account.id,
                accountName: selection.account.name,
                status: 200,
                latencyMs: Math.max(0, now() - startedAt)
              })
            }
          } catch (error) {
            if (!recorded) {
              recorded = true
              const status =
                error instanceof WingmanError && error.code === 'RATE_LIMITED'
                  ? 429
                  : 502
              deps.requestLog?.record({
                endpoint: '/v1/messages',
                model: body.model,
                accountId: selection.account.id,
                accountName: selection.account.name,
                status,
                latencyMs: Math.max(0, now() - startedAt),
                errorCode:
                  error instanceof WingmanError ? error.code : 'UPSTREAM_ERROR'
              })
            }
            if (error instanceof WingmanError && error.code === 'RATE_LIMITED') {
              deps.router.report429(selection.account.id)
            }
            yield errorEvent(error)
          }
        })()
        return reply.send(Readable.from(stream))
      }

      try {
        const chunks: ChatCompletionChunk[] = []
        for await (const chunk of generator) chunks.push(chunk)
        deps.router.reportSuccess(selection.account.id)
        const response = assembleChatCompletion(chat, chunks, now())
        deps.router.recordRequest(selection.account.id)
        deps.requestLog?.record({
          endpoint: '/v1/messages',
          model: body.model,
          accountId: selection.account.id,
          accountName: selection.account.name,
          status: 200,
          latencyMs: Math.max(0, now() - startedAt)
        })
        return reply.send(chatToAnthropic(response, body.model))
      } catch (error) {
        if (!(error instanceof WingmanError)) throw error
        if (error.code === 'ALL_ACCOUNTS_EXHAUSTED') break
        if (error.code === 'RATE_LIMITED') {
          lastRateLimit = error
          lastFailureStatus = 429
          lastFailureCode = error.code
          finalAccount = selection.account
          deps.router.report429(selection.account.id)
          excluded.push(selection.account.id)
          continue
        }
        if (
          error.code === 'UNAUTHORIZED' ||
          error.code === 'UPSTREAM_ERROR' ||
          error.code === 'BAD_REQUEST'
        ) {
          finalAccount = selection.account
          lastFailureStatus =
            error.code === 'UPSTREAM_ERROR' ? 502 : 503
          lastFailureCode = error.code
          excluded.push(selection.account.id)
          continue
        }
        throw error
      }
    }

    if (lastRateLimit) {
      if (!recorded) {
        recorded = true
        deps.requestLog?.record({
          endpoint: '/v1/messages',
          model: body.model,
          ...(finalAccount
            ? { accountId: finalAccount.id, accountName: finalAccount.name }
            : {}),
          status: lastFailureStatus,
          latencyMs: Math.max(0, now() - startedAt),
          errorCode: lastFailureCode
        })
      }
      return reply.code(429).send({
        type: 'error',
        error: {
          type: 'rate_limit_error',
          message: lastRateLimit.message
        }
      })
    }

    if (!recorded) {
      deps.requestLog?.record({
        endpoint: '/v1/messages',
        model: body.model,
        ...(finalAccount
          ? { accountId: finalAccount.id, accountName: finalAccount.name }
          : {}),
        status: lastFailureStatus,
        latencyMs: Math.max(0, now() - startedAt),
        ...(lastFailureCode ? { errorCode: lastFailureCode } : {})
      })
    }
    return reply.code(503).send({
      type: 'error',
      error: {
        type: 'api_error',
        message: 'All Copilot accounts failed'
      }
    })
  })
}

export function createAnthropicServer(deps: AnthropicServerDeps): FastifyInstance {
  const app = Fastify()
  registerAnthropicRoutes(app, deps)
  return app
}
