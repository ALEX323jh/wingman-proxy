import { Readable } from 'node:stream'
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify'
import { WingmanError } from '../../shared/errors'
import {
  isChatCompletionRequest,
  type ChatCompletionChunk,
  type ChatCompletionRequest,
  type ChatCompletionResponse,
  type ChatMessage,
  type ChatToolCall,
  type Usage
} from '../../shared/protocol'
import type { CopilotClient } from '../copilot/client'
import type { Router, Selection } from '../router/router'
import type { Logger } from '../util/logger'
import { RequestLogBuffer } from './requestLog'

export interface OpenAIServerDeps {
  router: Pick<Router, 'select' | 'report429' | 'reportSuccess' | 'recordRequest'>
  client: Pick<CopilotClient, 'chatCompletionsStream' | 'models'>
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

function authenticationError(reply: FastifyReply): FastifyReply {
  return reply.code(401).send({
    error: {
      type: 'authentication_error',
      message: 'Invalid gateway key'
    }
  })
}

function wingmanErrorResponse(error: WingmanError): {
  error: { type: string; message: string; code: string }
} {
  return {
    error: {
      type: error.code,
      message: error.message,
      code: error.code
    }
  }
}

function generatedId(): string {
  return `chatcmpl-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
}

export function registerOpenAIRoutes(app: FastifyInstance, deps: OpenAIServerDeps): void {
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
    const apiKey =
      typeof request.headers['x-api-key'] === 'string'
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
    reply.code(500).send({
      error: {
        type: 'api_error',
        message: 'Internal error'
      }
    })
  })

  app.get('/v1/models', { preHandler: authenticate }, async (request, reply) => {
    const selection = await deps.router.select()
    const models = await deps.client.models(selection.account.token)
    return reply.send({
      object: 'list',
      data: models.map((model) => ({
        id: model.id,
        object: 'model',
        created: Math.floor(now() / 1000),
        owned_by: 'copilot'
      }))
    })
  })

  app.post(
    '/v1/chat/completions',
    { preHandler: authenticate },
    async (request, reply) => {
      const startedAt = now()
      if (!isChatCompletionRequest(request.body)) {
        deps.requestLog?.record({
          endpoint: '/v1/chat/completions',
          model: typeof request.body === 'object' && request.body !== null && 'model' in request.body
            ? String(request.body.model)
            : '',
          status: 400,
          latencyMs: Math.max(0, now() - startedAt),
          errorCode: 'BAD_REQUEST'
        })
        return reply.code(400).send({
          error: {
            type: 'invalid_request_error',
            message: 'Invalid request body'
          }
        })
      }

      const body = request.body as ChatCompletionRequest
      const excluded: string[] = []
      let lastError: WingmanError | undefined
      let lastFailureStatus = 503
      let lastFailureCode: string | undefined
      let finalAccount: Selection['account'] | undefined
      let recorded = false

      for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
        let selection: Selection
        try {
          selection = await deps.router.select({ excludeAccountIds: excluded })
        } catch (error) {
          if (error instanceof WingmanError) {
            if (error.code === 'ALL_ACCOUNTS_EXHAUSTED') break
            if (error.code === 'RATE_LIMITED') {
              lastError = error
              lastFailureStatus = 429
              lastFailureCode = error.code
            } else {
              lastFailureStatus = error.code === 'UPSTREAM_ERROR' ? 502 : 503
              lastFailureCode = error.code
            }
            throw error
          }
          throw error
        }

        const generator = deps.client.chatCompletionsStream(selection.account.token, body)

        if (body.stream === true) {
          try {
            const first = await generator.next()
            if (first.done) {
              throw new WingmanError(
                'UPSTREAM_ERROR',
                'Copilot chat stream returned no chunks',
                502
              )
            }

            deps.router.reportSuccess(selection.account.id)
            const firstChunk = first.value

            const stream = (async function* () {
              yield `data: ${JSON.stringify(firstChunk)}\n\n`
              try {
                let next = await generator.next()
                while (!next.done) {
                  yield `data: ${JSON.stringify(next.value)}\n\n`
                  next = await generator.next()
                }
                yield 'data: [DONE]\n\n'
                if (!recorded) {
                  recorded = true
                  deps.router.recordRequest(selection.account.id)
                  deps.requestLog?.record({
                    endpoint: '/v1/chat/completions',
                    model: body.model,
                    accountId: selection.account.id,
                    accountName: selection.account.name,
                    status: 200,
                    latencyMs: Math.max(0, now() - startedAt)
                  })
                }
              } catch (error) {
                const message =
                  error instanceof WingmanError ? error.message : 'Stream failed'
                if (!recorded) {
                  recorded = true
                  const status =
                    error instanceof WingmanError && error.code === 'RATE_LIMITED'
                      ? 429
                      : 502
                  deps.requestLog?.record({
                    endpoint: '/v1/chat/completions',
                    model: body.model,
                    accountId: selection.account.id,
                    accountName: selection.account.name,
                    status,
                    latencyMs: Math.max(0, now() - startedAt),
                    errorCode:
                      error instanceof WingmanError ? error.code : 'UPSTREAM_ERROR'
                  })
                }
                yield `data: ${JSON.stringify({
                  error: { type: 'api_error', message }
                })}\n\n`
              }
            })()

            reply.raw.setHeader('Content-Type', 'text/event-stream')
            reply.raw.setHeader('Cache-Control', 'no-cache')
            reply.raw.setHeader('Connection', 'keep-alive')
            reply.raw.setHeader('X-Accel-Buffering', 'no')
            return reply.send(Readable.from(stream))
          } catch (error) {
            if (error instanceof WingmanError) {
              if (error.code === 'ALL_ACCOUNTS_EXHAUSTED') break
              if (error.code === 'RATE_LIMITED') {
                lastError = error
                lastFailureStatus = 429
                lastFailureCode = error.code
                deps.router.report429(selection.account.id)
                excluded.push(selection.account.id)
                finalAccount = selection.account
                continue
              }
              if (
                error.code === 'UNAUTHORIZED' ||
                error.code === 'UPSTREAM_ERROR' ||
                error.code === 'BAD_REQUEST'
              ) {
                excluded.push(selection.account.id)
                finalAccount = selection.account
                lastFailureStatus =
                  error.code === 'UPSTREAM_ERROR' ? 502 : 503
                lastFailureCode = error.code
                continue
              }
              throw error
            }
            throw error
          }
        }

        try {
          const chunks: ChatCompletionChunk[] = []
          for await (const chunk of generator) chunks.push(chunk)

          deps.router.reportSuccess(selection.account.id)
          const response = assembleChatCompletion(body, chunks, now())
          deps.router.recordRequest(selection.account.id)
          deps.requestLog?.record({
            endpoint: '/v1/chat/completions',
            model: body.model,
            accountId: selection.account.id,
            accountName: selection.account.name,
            status: 200,
            latencyMs: Math.max(0, now() - startedAt)
          })
          return reply.send(response)
        } catch (error) {
          if (error instanceof WingmanError) {
            if (error.code === 'ALL_ACCOUNTS_EXHAUSTED') break
            if (error.code === 'RATE_LIMITED') {
              lastError = error
              lastFailureStatus = 429
              lastFailureCode = error.code
              deps.router.report429(selection.account.id)
              excluded.push(selection.account.id)
              finalAccount = selection.account
              continue
            }
            if (
              error.code === 'UNAUTHORIZED' ||
              error.code === 'UPSTREAM_ERROR' ||
              error.code === 'BAD_REQUEST'
            ) {
              excluded.push(selection.account.id)
              finalAccount = selection.account
              lastFailureStatus =
                error.code === 'UPSTREAM_ERROR' ? 502 : 503
              lastFailureCode = error.code
              continue
            }
            throw error
          }
          throw error
        }
      }

      if (lastError) {
        if (!recorded) {
          recorded = true
          deps.requestLog?.record({
            endpoint: '/v1/chat/completions',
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
          error: {
            type: 'rate_limit_error',
            message: lastError.message
          }
        })
      }

      if (!recorded) {
        recorded = true
        deps.requestLog?.record({
          endpoint: '/v1/chat/completions',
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
        error: {
          type: 'api_error',
          message: 'All Copilot accounts failed'
        }
      })
    }
  )
}

export function createOpenAIServer(deps: OpenAIServerDeps): FastifyInstance {
  const app = Fastify()
  registerOpenAIRoutes(app, deps)
  return app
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
      if (rawToolCalls) {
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
  }

  const message: ChatMessage = {
    role: 'assistant',
    content,
    ...(toolCalls.size > 0
      ? { tool_calls: Array.from(toolCalls.entries()).sort(([a], [b]) => a - b).map(([, call]) => call) }
      : {})
  }

  return {
    id: first?.id ?? generatedId(),
    object: 'chat.completion',
    created: first?.created ?? Math.floor(now / 1000),
    model: first?.model ?? request.model,
    choices: [
      {
        index: 0,
        message,
        finish_reason: finishReason
      }
    ],
    ...(usage === undefined ? {} : { usage })
  }
}
