import type { IntegrationKind } from '../schemas/integrations'
import type { EndpointId } from './contract'

/**
 * Which endpoints the NEXORA server answers today. The server returns 501 "not available yet" for
 * the rest; in development the web app shows labelled sample data for them instead
 * (NEXT_PUBLIC_DATA_SOURCE=hybrid). Grows phase by phase — never list an endpoint here before the
 * server implements it for real.
 */
export const SERVER_ENDPOINTS: ReadonlySet<EndpointId> = new Set<EndpointId>([
  // Phase 2: identity, settings and stored configuration
  'auth.status',
  'auth.setup',
  'auth.login',
  'auth.logout',
  'auth.changePassword',
  'auth.sessions',
  'auth.revokeOtherSessions',
  'auth.forgotPassword',
  'auth.resetPassword',
  'system.status',
  'business.get',
  'business.update',
  'preferences.get',
  'preferences.update',
  'integrations.list',
  'integrations.connect',
  'integrations.disconnect',
  'integrations.setEnabled',
  'whatsapp.routing',
  'whatsapp.updateRouting',
  'automations.list',
  'automations.setEnabled',
  'automations.updateConfig',
  'automations.runs',
  'notifications.settings',
  'notifications.updateSettings',
  'notifications.feed',
  'notifications.markAllRead',
  'ai.knowledge',
  'ai.createKnowledge',
  'ai.updateKnowledge',
  'ai.deleteKnowledge',
  'ai.settings',
  'ai.updateSettings',
  'ads.guard',
  'ads.updateGuard',
  // Phase 3, step 1: Shopify
  'integrations.test',
  'integrations.activity',
  'orders.list',
  'orders.counts',
  'orders.get',
  'orders.confirm',
  'orders.cancel',
  'orders.updateAddress',
  'ads.products',
  // Phase 3, step 2: Meta Ads
  'integrations.choices',
  'ads.overview',
  'ads.campaigns',
  'ads.setCampaignStatus',
  'ads.updateCampaign',
  'ads.uploadMedia',
  'ads.createCampaign',
  // Phase 4: automation engine, workflows, ad suggestions, notifications
  'automations.overview',
  'automations.setPaused',
  'automations.test',
  'automations.retryRun',
  'automations.stopRun',
  'automations.settings',
  'automations.updateSettings',
  'workflows.list',
  'workflows.create',
  'workflows.update',
  'workflows.delete',
  'workflows.setEnabled',
  'workflows.setPaused',
  'workflows.test',
  'ads.recommendations',
  'ads.decide',
  'notifications.sendTest',
  // Phase 5: messaging channels, AI support, owner assistant, analytics, reports
  'orders.resendConfirmation',
  'inbox.list',
  'inbox.counts',
  'inbox.messages',
  'inbox.send',
  'inbox.markRead',
  'inbox.setMode',
  'inbox.setStatus',
  'inbox.suggest',
  'inbox.discardDraft',
  'whatsapp.accounts',
  'whatsapp.addAccount',
  'whatsapp.pairing',
  'whatsapp.reconnect',
  'whatsapp.removeAccount',
  'ai.importDocument',
  'ai.testReply',
  'ai.providers',
  'ai.setModel',
  'ai.usage',
  'assistant.threads',
  'assistant.messages',
  'assistant.ask',
  'assistant.deleteThread',
  'ads.insights',
  'ads.generateCopy',
  'dashboard.summary',
  'dashboard.activity',
  'analytics.report',
  'analytics.export',
  'analytics.costs',
  'analytics.updateCosts',
  'analytics.productCosts',
  'analytics.setProductCost',
  'analytics.expenses',
  'analytics.createExpense',
  'analytics.updateExpense',
  'analytics.deleteExpense',
  'analytics.insights',
  'analytics.generateInsights',
  'reports.list',
  'reports.get',
  'reports.generate',
  'reports.export',
  'reports.delete'
])

/**
 * Not answered yet, and never replaced by sample data: they act on a real connection (checking
 * keys, linking a WhatsApp number, sending a test message), so pretending would mislead. Empty
 * since Phase 5: the server answers every endpoint.
 */
export const LIVE_ONLY_ENDPOINTS: ReadonlySet<EndpointId> = new Set<EndpointId>([])

/**
 * Integrations NEXORA can check and use with the provider. Keys for the others are stored
 * encrypted and stay "saved · not checked".
 */
export const LIVE_INTEGRATIONS: ReadonlySet<IntegrationKind> = new Set<IntegrationKind>(['shopify', 'meta_ads', 'wa_baileys', 'wa_cloud', 'messenger', 'instagram', 'openai', 'gemini', 'claude'])
