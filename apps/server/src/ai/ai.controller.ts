import { Controller, Inject, Req, Res } from '@nestjs/common'
import { integrationDef } from '@nexora/shared'
import type { Request, Response } from 'express'
import multer from 'multer'
import { AuditService } from '../audit/audit.service'
import { Ctx } from '../auth/auth.guard'
import { Requires } from '../auth/permissions'
import { RateLimitService } from '../auth/rate-limit.service'
import type { AuthContext } from '../auth/sessions.service'
import { Endpoint, Input, type In, type Out } from '../core/contract'
import { AppError, invalid, tooMany } from '../core/errors'
import { IntegrationsService } from '../integrations/integrations.service'
import { SettingsService } from '../settings/settings.service'
import { AiService } from './ai.service'
import { DOCUMENT_MAX_BYTES, KnowledgeService } from './knowledge.service'
import { SupportService } from './support.service'

/** AI behaviour, knowledge, models and usage. Keys are managed in Integrations and never appear here. */
@Controller()
export class AiController {
  // Held in memory only: the text is kept, the file isn't.
  private readonly upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: DOCUMENT_MAX_BYTES, files: 1, fields: 5, parts: 6 } })

  constructor(
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(IntegrationsService) private readonly integrations: IntegrationsService,
    @Inject(KnowledgeService) private readonly knowledge: KnowledgeService,
    @Inject(SupportService) private readonly support: SupportService,
    @Inject(AiService) private readonly ai: AiService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(RateLimitService) private readonly limits: RateLimitService
  ) {}

  @Endpoint('ai.settings')
  get(@Ctx() ctx: AuthContext): Promise<Out<'ai.settings'>> {
    return this.settings.get(ctx.businessId, 'ai.support')
  }

  @Requires('support:manage')
  @Endpoint('ai.updateSettings')
  async update(@Ctx() ctx: AuthContext, @Input() input: In<'ai.updateSettings'>, @Req() req: Request): Promise<Out<'ai.updateSettings'>> {
    const before = await this.settings.get(ctx.businessId, 'ai.support')
    const { primary } = input.provider
    if (primary && primary !== before.provider.primary && !(await this.integrations.connectedSet(ctx.businessId)).has(primary)) {
      throw invalid(`Connect ${integrationDef(primary).name} in Integrations before choosing it.`)
    }
    const saved = await this.settings.set(ctx.businessId, 'ai.support', input)
    await this.support.settingsChanged(ctx.businessId)
    const changed = (Object.keys(saved) as (keyof typeof saved)[]).filter((k) => JSON.stringify(saved[k]) !== JSON.stringify(before[k]))
    await this.audit.record({ action: 'ai.settings_updated', businessId: ctx.businessId, userId: ctx.userId, meta: { changed }, req })
    return saved
  }

  /* ------------------------------------------------------------- knowledge ---- */

  @Endpoint('ai.knowledge')
  list(@Ctx() ctx: AuthContext): Promise<Out<'ai.knowledge'>> {
    return this.knowledge.list(ctx.businessId)
  }

  @Requires('support:manage')
  @Endpoint('ai.createKnowledge')
  create(@Ctx() ctx: AuthContext, @Input() input: In<'ai.createKnowledge'>): Promise<Out<'ai.createKnowledge'>> {
    return this.knowledge.create(ctx.businessId, input)
  }

  @Requires('support:manage')
  @Endpoint('ai.updateKnowledge')
  updateEntry(@Ctx() ctx: AuthContext, @Input() input: In<'ai.updateKnowledge'>): Promise<Out<'ai.updateKnowledge'>> {
    const { id, ...data } = input
    return this.knowledge.update(ctx.businessId, id, data)
  }

  @Requires('support:manage')
  @Endpoint('ai.deleteKnowledge')
  async remove(@Ctx() ctx: AuthContext, @Input() input: In<'ai.deleteKnowledge'>): Promise<Out<'ai.deleteKnowledge'>> {
    await this.knowledge.remove(ctx.businessId, input.id)
    return { ok: true }
  }

  @Requires('support:manage')
  @Endpoint('ai.importDocument')
  async importDocument(@Ctx() ctx: AuthContext, @Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<Out<'ai.importDocument'>> {
    await new Promise<void>((resolve, reject) =>
      this.upload.single('file')(req, res, (err: unknown) => {
        if (!err) return resolve()
        if (err instanceof multer.MulterError) return reject(err.code === 'LIMIT_FILE_SIZE' ? new AppError(413, 'payload_too_large', `Documents can be up to ${DOCUMENT_MAX_BYTES / 1024 / 1024} MB.`) : invalid('Upload one document at a time.', { file: 'Choose one file' }))
        reject(err as Error)
      })
    )
    if (!req.file) throw invalid('Choose a document.', { file: 'Choose a file' })
    // Browsers send the name as UTF-8; multer reads it as Latin-1.
    return this.knowledge.importDocument(ctx.businessId, { name: Buffer.from(req.file.originalname, 'latin1').toString('utf8'), data: req.file.buffer })
  }

  /* ---------------------------------------------------------- trying it out ---- */

  @Requires('support:manage')
  @Endpoint('ai.testReply')
  async test(@Ctx() ctx: AuthContext, @Input() input: In<'ai.testReply'>): Promise<Out<'ai.testReply'>> {
    await this.limits.ai(ctx.businessId)
    return this.support.test(ctx.businessId, input.message)
  }

  /* -------------------------------------------------------- models and usage ---- */

  @Endpoint('ai.providers')
  providers(@Ctx() ctx: AuthContext): Promise<Out<'ai.providers'>> {
    return this.ai.providers(ctx.businessId)
  }

  @Requires('integrations:manage')
  @Endpoint('ai.setModel')
  async setModel(@Ctx() ctx: AuthContext, @Input() input: In<'ai.setModel'>, @Req() req: Request): Promise<Out<'ai.setModel'>> {
    const out = await this.ai.setModel(ctx.businessId, input)
    await this.audit.record({ action: 'ai.model_changed', businessId: ctx.businessId, userId: ctx.userId, target: input.kind, meta: { model: input.model, analysisModel: input.analysisModel }, req })
    return out
  }

  @Endpoint('ai.usage')
  usage(@Ctx() ctx: AuthContext, @Input() input: In<'ai.usage'>): Promise<Out<'ai.usage'>> {
    return this.ai.usage(ctx.businessId, input.range)
  }
}
