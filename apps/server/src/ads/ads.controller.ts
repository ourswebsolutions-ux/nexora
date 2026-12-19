import { randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { Controller, Get, Inject, Param, Req, Res } from '@nestjs/common'
import type { Request, Response } from 'express'
import multer from 'multer'
import { checkRange } from '../analytics/range'
import { Ctx } from '../auth/auth.guard'
import { Requires } from '../auth/permissions'
import { RateLimitService } from '../auth/rate-limit.service'
import type { AuthContext } from '../auth/sessions.service'
import { Endpoint, Input, type In, type Out } from '../core/contract'
import { AppError, invalid } from '../core/errors'
import { AdCopyService } from './ad-copy.service'
import { AdsService, VIDEO_MAX_BYTES } from './ads.service'
import { RecommendationsService } from './recommendations.service'

/** Meta Ads campaigns, results and changes (Phase 3). */
@Controller()
export class AdsController {
  private readonly upload: ReturnType<typeof multer>

  constructor(
    @Inject(AdsService) private readonly ads: AdsService,
    @Inject(RecommendationsService) private readonly recommendations: RecommendationsService,
    @Inject(AdCopyService) private readonly copy: AdCopyService,
    @Inject(RateLimitService) private readonly limits: RateLimitService
  ) {
    this.upload = multer({
      storage: multer.diskStorage({
        destination: (_req, _file, cb) => void mkdir(this.ads.mediaDir, { recursive: true }).then(() => cb(null, this.ads.mediaDir), (e: Error) => cb(e, '')),
        // A random name: the owner's file name is only stored for display.
        filename: (_req, _file, cb) => cb(null, randomUUID())
      }),
      limits: { fileSize: VIDEO_MAX_BYTES, files: 1, fields: 5, parts: 6 }
    })
  }

  @Endpoint('ads.overview')
  overview(@Ctx() ctx: AuthContext, @Input() input: In<'ads.overview'>): Promise<Out<'ads.overview'>> {
    return this.ads.overview(ctx.businessId, input.range)
  }

  @Endpoint('ads.campaigns')
  campaigns(@Ctx() ctx: AuthContext, @Input() input: In<'ads.campaigns'>): Promise<Out<'ads.campaigns'>> {
    return this.ads.campaigns(ctx.businessId, input.range)
  }

  @Endpoint('ads.insights')
  performance(@Ctx() ctx: AuthContext, @Input() input: In<'ads.insights'>): Promise<Out<'ads.insights'>> {
    checkRange(input.range)
    return this.ads.performance(ctx.businessId, input.range)
  }

  /** Text suggestions only; the owner chooses and edits before anything is created. */
  @Requires('ads:manage')
  @Endpoint('ads.generateCopy')
  async generateCopy(@Ctx() ctx: AuthContext, @Input() input: In<'ads.generateCopy'>): Promise<Out<'ads.generateCopy'>> {
    await this.limits.ai(ctx.businessId)
    return this.copy.generate(ctx.businessId, input)
  }

  @Requires('ads:manage')
  @Endpoint('ads.setCampaignStatus')
  setStatus(@Ctx() ctx: AuthContext, @Input() input: In<'ads.setCampaignStatus'>, @Req() req: Request): Promise<Out<'ads.setCampaignStatus'>> {
    return this.ads.setStatus(ctx, input.id, input.status, req)
  }

  @Requires('ads:manage')
  @Endpoint('ads.updateCampaign')
  update(@Ctx() ctx: AuthContext, @Input() input: In<'ads.updateCampaign'>, @Req() req: Request): Promise<Out<'ads.updateCampaign'>> {
    return this.ads.update(ctx, input, req)
  }

  /** Suggested changes from "Find ways to improve ads", "Pause ads that waste money" and workflows. */
  @Endpoint('ads.recommendations')
  suggestions(@Ctx() ctx: AuthContext): Promise<Out<'ads.recommendations'>> {
    return this.recommendations.list(ctx.businessId)
  }

  @Requires('ads:manage')
  @Endpoint('ads.decide')
  decide(@Ctx() ctx: AuthContext, @Input() input: In<'ads.decide'>, @Req() req: Request): Promise<Out<'ads.decide'>> {
    return this.recommendations.decide(ctx, input.id, input.decision, req)
  }

  @Requires('ads:manage')
  @Endpoint('ads.createCampaign')
  create(@Ctx() ctx: AuthContext, @Input() input: In<'ads.createCampaign'>, @Req() req: Request): Promise<Out<'ads.createCampaign'>> {
    return this.ads.create(ctx, input, req)
  }

  /** Multipart upload of one photo or video ("file"). Saved to MEDIA_DIR under a random name. */
  @Requires('ads:manage')
  @Endpoint('ads.uploadMedia')
  async uploadMedia(@Ctx() ctx: AuthContext, @Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<Out<'ads.uploadMedia'>> {
    await new Promise<void>((resolve, reject) =>
      this.upload.single('file')(req, res, (err: unknown) => {
        if (!err) return resolve()
        if (err instanceof multer.MulterError) {
          if (err.code === 'LIMIT_FILE_SIZE') return reject(new AppError(413, 'payload_too_large', 'Videos can be up to 1 GB and photos up to 30 MB.'))
          return reject(invalid('Upload one photo or video at a time.', { file: 'Choose one file' }))
        }
        reject(err as Error)
      })
    )
    const file = req.file
    if (!file) throw invalid('Choose a photo or video.', { file: 'Choose a file' })
    return this.ads.saveMedia(ctx.businessId, file)
  }

  /** The uploaded file, for previews in the ad builder. Signed-in users of the same business only. */
  @Get('ads/media/:id/file')
  async mediaFile(@Ctx() ctx: AuthContext, @Param('id') id: string, @Res() res: Response): Promise<void> {
    const f = await this.ads.mediaFile(ctx.businessId, id)
    res.setHeader('Content-Type', f.mimeType)
    res.setHeader('Content-Length', String(f.bytes))
    res.setHeader('Cache-Control', 'private, max-age=86400')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    // The web app may run on another port in development (same site): allow it to show the file.
    res.setHeader('Cross-Origin-Resource-Policy', 'same-site')
    createReadStream(f.path).pipe(res)
  }
}
