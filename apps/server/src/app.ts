import { createRequire } from 'node:module'
import 'reflect-metadata'
import { NestFactory } from '@nestjs/core'
import type { NestExpressApplication } from '@nestjs/platform-express'
import type { LoggerService } from '@nestjs/common'
import cookieParser from 'cookie-parser'
import express, { type Request, type Response } from 'express'
import helmet from 'helmet'
import type { Logger } from 'pino'
import type { Config } from './config/env'
import { accessLog, API_PREFIX, ContractInterceptor, ErrorFilter, ipRateLimit, jsonBody, originCheck, requestId } from './core/http'
import { serveWeb } from './core/web'
import { ApiModule } from './modules'

const WEBHOOK_PREFIX = `/${API_PREFIX}/webhooks`
import type { JobQueue } from './queue/job-queue'

export function nestLogger(log: Logger): LoggerService {
  const ctx = (c: unknown) => (typeof c === 'string' ? { context: c } : {})
  return {
    log: (m: unknown, c?: unknown) => log.debug(ctx(c), String(m)),
    error: (m: unknown, trace?: unknown, c?: unknown) => log.error({ ...ctx(c), trace }, String(m)),
    warn: (m: unknown, c?: unknown) => log.warn(ctx(c), String(m)),
    debug: (m: unknown, c?: unknown) => log.debug(ctx(c), String(m)),
    verbose: (m: unknown, c?: unknown) => log.trace(ctx(c), String(m))
  }
}

/** Builds the HTTP api with every security layer. Shared by main.api.ts and the tests. */
export async function createApiApp(config: Config, log: Logger, queue: JobQueue): Promise<NestExpressApplication> {
  const app = await NestFactory.create<NestExpressApplication>(ApiModule.register(config, log, queue), { logger: nestLogger(log), bodyParser: false })
  app.set('trust proxy', config.TRUST_PROXY)
  app.set('query parser', 'simple')
  app.disable('x-powered-by')

  app.use(requestId)
  app.use(accessLog(log))
  // Local mode: the web app from the same address as the api (a VPS uses Caddy instead).
  if (config.WEB_DIR) app.use(serveWeb(config.WEB_DIR, config.PUBLIC_URL))
  app.use(
    helmet({
      // The API serves JSON (and the docs page); nothing here may be framed or sniffed.
      contentSecurityPolicy: { directives: { defaultSrc: ["'self'"], imgSrc: ["'self'", 'data:'], styleSrc: ["'self'", "'unsafe-inline'"], frameAncestors: ["'none'"] } },
      hsts: config.production ? { maxAge: 31_536_000, includeSubDomains: true } : false,
      referrerPolicy: { policy: 'no-referrer' }
    })
  )
  app.enableCors({
    origin: config.allowedOrigins,
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'DELETE'],
    allowedHeaders: ['content-type', 'x-request-id'],
    exposedHeaders: ['x-request-id', 'retry-after'],
    maxAge: 600
  })
  // Webhooks come from Shopify/Meta servers in bursts: their own, larger limit; signatures are
  // checked on the exact raw bytes, so their bodies are kept raw (express.json then skips them).
  const general = ipRateLimit()
  app.use(`${WEBHOOK_PREFIX}/`, ipRateLimit(3000))
  app.use((req: Request, res: Response, next: () => void) => (req.path.startsWith(`${WEBHOOK_PREFIX}/`) ? next() : general(req, res, next)))
  app.use(originCheck(config))
  app.use(cookieParser())
  app.use(`${WEBHOOK_PREFIX}/`, jsonBody(express.raw({ type: () => true, limit: '5mb' })))
  app.use(jsonBody(express.json({ limit: '100kb' })))
  app.use((_req: Request, res: Response, next: () => void) => {
    res.setHeader('Cache-Control', 'no-store')
    next()
  })

  if (config.apiDocs) mountDocs(app)

  app.setGlobalPrefix(API_PREFIX)
  app.useGlobalFilters(new ErrorFilter(log))
  app.useGlobalInterceptors(new ContractInterceptor(log))
  app.enableShutdownHooks()
  await app.init()
  return app
}

/** Swagger UI at /api/docs, reading /api/v1/openapi.json. Off in production unless API_DOCS=true. */
function mountDocs(app: NestExpressApplication): void {
  const require = createRequire(import.meta.url)
  const dist = (require('swagger-ui-dist') as { getAbsoluteFSPath: () => string }).getAbsoluteFSPath()
  app.use('/api/docs/init.js', (_req: Request, res: Response) => {
    res.type('application/javascript').send("window.ui = SwaggerUIBundle({ url: '/api/v1/openapi.json', dom_id: '#swagger', withCredentials: true })")
  })
  app.use('/api/docs/', (req: Request, res: Response, next: () => void) => {
    if (req.path !== '/') return next()
    res.type('html').send(
      '<!doctype html><html><head><meta charset="utf-8"><title>NEXORA API</title><link rel="stylesheet" href="/api/docs/swagger-ui.css"></head><body><div id="swagger"></div><script src="/api/docs/swagger-ui-bundle.js"></script><script src="/api/docs/init.js"></script></body></html>'
    )
  })
  app.use('/api/docs', express.static(dist, { index: false }))
}
