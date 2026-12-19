import { Inject, Injectable } from '@nestjs/common'
import type { Prisma } from '@nexora/db'
import { KNOWLEDGE_MAX, type KnowledgeItem, type KnowledgeKind } from '@nexora/shared'
import { invalid, notFound } from '../core/errors'
import { PrismaService } from '../core/providers'
import { EventsService } from '../events/events.service'
import { chunks, rank } from './search'

export interface KnowledgePassage {
  id: string
  kind: KnowledgeKind
  title: string
  text: string
}

const TYPES: Record<string, 'pdf' | 'docx' | 'text'> = { pdf: 'pdf', docx: 'docx', txt: 'text', md: 'text', csv: 'text' }
export const DOCUMENT_MAX_BYTES = 10 * 1024 * 1024
const MAX_ITEMS = 1000

/**
 * What the AI may say about the business: entries the owner wrote or took from a document. Every
 * query is limited to one business, so one business's knowledge can't reach another's customers.
 * Changes apply to the very next answer.
 */
@Injectable()
export class KnowledgeService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(EventsService) private readonly events: EventsService
  ) {}

  async list(businessId: string): Promise<KnowledgeItem[]> {
    return (await this.db.knowledgeItem.findMany({ where: { businessId }, orderBy: { updatedAt: 'desc' }, take: MAX_ITEMS })).map(toApi)
  }

  async create(businessId: string, data: { kind: KnowledgeKind; title: string; content: string; enabled: boolean; source?: string; fileName?: string }): Promise<KnowledgeItem> {
    if ((await this.db.knowledgeItem.count({ where: { businessId } })) >= MAX_ITEMS) throw invalid(`You can keep up to ${MAX_ITEMS} entries. Delete some you no longer need.`)
    const row = await this.db.knowledgeItem.create({ data: { businessId, ...data } })
    await this.changed(businessId)
    return toApi(row)
  }

  async update(businessId: string, id: string, data: Prisma.KnowledgeItemUpdateManyMutationInput): Promise<KnowledgeItem> {
    // Scoped by business: another business's id simply isn't found.
    const r = await this.db.knowledgeItem.updateMany({ where: { id, businessId }, data })
    if (r.count !== 1) throw notFound('entry')
    await this.changed(businessId)
    return toApi((await this.db.knowledgeItem.findUnique({ where: { id } }))!)
  }

  async remove(businessId: string, id: string): Promise<void> {
    const r = await this.db.knowledgeItem.deleteMany({ where: { id, businessId } })
    if (r.count !== 1) throw notFound('entry')
    await this.changed(businessId)
  }

  private changed(businessId: string): Promise<void> {
    return this.events.publish(businessId, 'knowledge.changed', ['ai.knowledge'])
  }

  /** Reads the text of an uploaded document into a new entry. The file itself isn't kept. */
  async importDocument(businessId: string, file: { name: string; data: Buffer }): Promise<KnowledgeItem> {
    const type = TYPES[file.name.toLowerCase().split('.').pop() ?? '']
    if (!type) throw invalid('Choose a PDF, Word (.docx), text, Markdown or CSV file.', { file: 'This type of file can’t be read' })
    let text: string
    try {
      text = await readDocument(type, file.data)
    } catch {
      throw invalid('NEXORA couldn’t read this file. It may be damaged or protected with a password.', { file: 'Couldn’t be read' })
    }
    text = text.replace(/\u0000/g, '').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
    if (text.length < 20) throw invalid('There is no text in this file. Scanned pages are pictures: type the important parts as an entry instead.', { file: 'No text found' })
    if (text.length > KNOWLEDGE_MAX) throw invalid(`This document is too long (${Math.round(text.length / 1000)}K characters; the limit is ${KNOWLEDGE_MAX / 1000}K). Split it into smaller files.`, { file: 'Too long' })
    const title = file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim().slice(0, 160) || 'Document'
    return this.create(businessId, { kind: 'document', title, content: text, enabled: true, source: 'document', fileName: file.name.slice(0, 191) })
  }

  /**
   * The passages that matter for a question, within `budget` characters. A small knowledge base is
   * sent whole, so nothing is missed because of different wording; a large one is searched, and the
   * entries with instructions for the AI are always included.
   */
  async select(businessId: string, query: string, budget = 14_000): Promise<KnowledgePassage[]> {
    const rows = await this.db.knowledgeItem.findMany({ where: { businessId, enabled: true }, select: { id: true, kind: true, title: true, content: true }, orderBy: [{ kind: 'asc' }, { createdAt: 'asc' }], take: MAX_ITEMS })
    const whole = rows.map((r) => ({ id: r.id, kind: r.kind as KnowledgeKind, title: r.title, text: r.content }))
    if (whole.reduce((n, r) => n + r.title.length + r.text.length, 0) <= budget) return whole
    const pieces = whole.flatMap((r) => chunks(r.text).map((text) => ({ ...r, text })))
    const always = pieces.filter((p) => p.kind === 'support')
    const ranked = rank(query, pieces.filter((p) => p.kind !== 'support'), (p) => ({ title: p.title, body: p.text }), 40).map((r) => r.item)
    const out: KnowledgePassage[] = []
    let used = 0
    for (const p of [...always, ...ranked]) {
      if (used + p.text.length > budget) continue
      used += p.text.length + p.title.length
      out.push(p)
    }
    return out
  }
}

async function readDocument(type: 'pdf' | 'docx' | 'text', data: Buffer): Promise<string> {
  if (type === 'text') return new TextDecoder('utf-8').decode(data).replace(/^﻿/, '')
  if (type === 'docx') {
    const mammoth = await import('mammoth')
    return (await (mammoth.default ?? mammoth).extractRawText({ buffer: data })).value
  }
  const { extractText, getDocumentProxy } = await import('unpdf')
  const pdf = await getDocumentProxy(new Uint8Array(data))
  const { text } = await extractText(pdf, { mergePages: false })
  return (text as string[]).join('\n\n')
}

function toApi(k: { id: string; kind: KnowledgeKind; title: string; content: string; source: string; fileName: string | null; enabled: boolean; updatedAt: Date }): KnowledgeItem {
  return { id: k.id, kind: k.kind, title: k.title, content: k.content, source: k.source === 'document' ? 'document' : 'manual', fileName: k.fileName, enabled: k.enabled, updatedAt: k.updatedAt.toISOString() }
}
