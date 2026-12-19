import { z } from 'zod'
import { DateRange, Empty, Id, IdInput, Ok, paged } from '../schemas/common'
import {
  AuthStatus,
  Business,
  ChangePasswordInput,
  ForgotPasswordInput,
  ForgotPasswordResult,
  LoginInput,
  ResetPasswordInput,
  SessionInfo,
  SetupInput,
  SystemStatus
} from '../schemas/auth'
import {
  CancelOrderInput,
  Order,
  OrderCounts,
  OrderListItem,
  OrdersQuery,
  UpdateAddressInput
} from '../schemas/orders'
import {
  Conversation,
  InboxQuery,
  Message,
  SendMessageInput,
  SetModeInput,
  SetStatusInput,
  Suggestion
} from '../schemas/inbox'
import {
  AdBrief,
  AdCopy,
  AdsInsights,
  AdsOverview,
  Campaign,
  CampaignsQuery,
  CreateCampaignInput,
  CreateCampaignResult,
  DecideInput,
  MediaAsset,
  Product,
  Recommendation,
  SetCampaignStatusInput,
  UpdateCampaignInput,
  SpendGuard
} from '../schemas/ads'
import {
  AiProviders,
  AiUsageReport,
  AssistantAnswer,
  AssistantAskInput,
  AssistantMessage,
  AssistantThread,
  KnowledgeInput,
  KnowledgeItem,
  KnowledgeUpdateInput,
  SetModelInput,
  SupportSettings,
  TestReply,
  TestReplyInput
} from '../schemas/ai'
import {
  ActivityItem,
  AnalyticsQuery,
  AnalyticsReport,
  CostSettings,
  DashboardSummary,
  Expense,
  ExpenseInput,
  ExportInput,
  ExportReportInput,
  GenerateReportInput,
  Insights,
  ProductCost,
  Report,
  ReportListItem,
  SetProductCostInput
} from '../schemas/dashboard'
import {
  AutomationConfigInput,
  AutomationKeyInput,
  AutomationRun,
  AutomationSettings,
  AutomationState,
  AutomationsOverview,
  RunsQuery,
  SetAutomationInput,
  SetPausedInput
} from '../schemas/automations'
import { AutomationTestResult, SetWorkflowEnabledInput, SetWorkflowPausedInput, UpdateWorkflowInput, Workflow, WorkflowIdInput, WorkflowInput } from '../schemas/workflows'
import {
  BaileysAccount,
  ConnectInput,
  Integration,
  KindInput,
  PairingState,
  SetEnabledInput,
  TestResult,
  IntegrationActivity,
  IntegrationChoice,
  WhatsAppRouting
} from '../schemas/integrations'
import { AppNotification, OwnerNotificationSettings, Preferences } from '../schemas/notifications'

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'

/**
 * json: JSON in, JSON out · download: JSON in, file (Blob) out · upload: multipart in, JSON out.
 * Path parameters are written `:name` and taken from the input object; GET sends the rest as a
 * query string, other methods as the JSON body.
 */
export interface Endpoint<I extends z.ZodType = z.ZodType, O extends z.ZodType = z.ZodType> {
  method: Method
  path: string
  input: I
  output: O
  kind: 'json' | 'download' | 'upload'
}

const ep = <I extends z.ZodType, O extends z.ZodType>(
  method: Method,
  path: string,
  input: I,
  output: O,
  kind: Endpoint['kind'] = 'json'
): Endpoint<I, O> => ({ method, path, input, output, kind })

const FileInput = z.object({ file: z.custom<Blob>((v) => typeof Blob !== 'undefined' && v instanceof Blob, 'Choose a file') })
const FileOutput = z.custom<Blob>((v) => typeof Blob !== 'undefined' && v instanceof Blob)

/**
 * The single list of endpoints. The web client, the development mock and the NestJS
 * controllers are all typed from this object, so the three cannot drift apart.
 */
export const contract = {
  // ------------------------------------------------------------------ auth
  'auth.status': ep('GET', '/auth/status', Empty, AuthStatus),
  'auth.setup': ep('POST', '/auth/setup', SetupInput, AuthStatus),
  'auth.login': ep('POST', '/auth/login', LoginInput, AuthStatus),
  'auth.logout': ep('POST', '/auth/logout', Empty, Ok),
  'auth.changePassword': ep('POST', '/auth/password', ChangePasswordInput, Ok),
  'auth.sessions': ep('GET', '/auth/sessions', Empty, z.array(SessionInfo)),
  'auth.revokeOtherSessions': ep('POST', '/auth/sessions/revoke-others', Empty, Ok),
  'auth.forgotPassword': ep('POST', '/auth/password/forgot', ForgotPasswordInput, ForgotPasswordResult),
  'auth.resetPassword': ep('POST', '/auth/password/reset', ResetPasswordInput, AuthStatus),
  'system.status': ep('GET', '/system/status', Empty, SystemStatus),

  // -------------------------------------------------------------- business
  'business.get': ep('GET', '/business', Empty, Business),
  'business.update': ep('PUT', '/business', Business, Business),
  'preferences.get': ep('GET', '/preferences', Empty, Preferences),
  'preferences.update': ep('PUT', '/preferences', Preferences, Preferences),

  // ------------------------------------------------------------- dashboard
  'dashboard.summary': ep('GET', '/dashboard/summary', z.object({ range: DateRange }), DashboardSummary),
  'dashboard.activity': ep('GET', '/dashboard/activity', z.object({ limit: z.number().int().min(1).max(50) }), z.array(ActivityItem)),

  // ---------------------------------------------------------------- orders
  'orders.list': ep('GET', '/orders', OrdersQuery, paged(OrderListItem)),
  'orders.counts': ep('GET', '/orders/counts', Empty, OrderCounts),
  'orders.get': ep('GET', '/orders/:id', IdInput, Order),
  'orders.confirm': ep('POST', '/orders/:id/confirm', IdInput, Order),
  'orders.cancel': ep('POST', '/orders/:id/cancel', CancelOrderInput, Order),
  'orders.updateAddress': ep('PUT', '/orders/:id/address', UpdateAddressInput, Order),
  'orders.resendConfirmation': ep('POST', '/orders/:id/resend-confirmation', IdInput, Order),

  // ----------------------------------------------------------------- inbox
  'inbox.list': ep('GET', '/inbox/conversations', InboxQuery, z.array(Conversation)),
  'inbox.counts': ep('GET', '/inbox/counts', Empty, z.object({ open: z.number(), needs_human: z.number(), closed: z.number(), unread: z.number() })),
  'inbox.messages': ep('GET', '/inbox/conversations/:id/messages', IdInput, z.array(Message)),
  'inbox.send': ep('POST', '/inbox/conversations/:id/messages', SendMessageInput, Message),
  'inbox.markRead': ep('POST', '/inbox/conversations/:id/read', IdInput, Ok),
  'inbox.setMode': ep('PUT', '/inbox/conversations/:id/mode', SetModeInput, Conversation),
  'inbox.setStatus': ep('PUT', '/inbox/conversations/:id/status', SetStatusInput, Conversation),
  'inbox.suggest': ep('POST', '/inbox/conversations/:id/suggest', IdInput, Suggestion),
  'inbox.discardDraft': ep('DELETE', '/inbox/conversations/:id/draft', IdInput, Conversation),

  // ------------------------------------------------------------------- ads
  'ads.overview': ep('GET', '/ads/overview', CampaignsQuery, AdsOverview),
  'ads.insights': ep('GET', '/ads/insights', CampaignsQuery, AdsInsights),
  'ads.campaigns': ep('GET', '/ads/campaigns', CampaignsQuery, z.array(Campaign)),
  'ads.setCampaignStatus': ep('PUT', '/ads/campaigns/:id/status', SetCampaignStatusInput, z.object({ campaign: Campaign, message: z.string() })),
  'ads.updateCampaign': ep('PATCH', '/ads/campaigns/:id', UpdateCampaignInput, z.object({ campaign: Campaign, message: z.string() })),
  'ads.recommendations': ep('GET', '/ads/recommendations', Empty, z.array(Recommendation)),
  'ads.decide': ep('POST', '/ads/recommendations/:id/decision', DecideInput, Recommendation),
  'ads.guard': ep('GET', '/ads/guard', Empty, SpendGuard),
  'ads.updateGuard': ep('PUT', '/ads/guard', SpendGuard, SpendGuard),
  'ads.products': ep('GET', '/ads/products', Empty, z.array(Product)),
  'ads.uploadMedia': ep('POST', '/ads/media', FileInput, MediaAsset, 'upload'),
  'ads.generateCopy': ep('POST', '/ads/copy', AdBrief, AdCopy),
  'ads.createCampaign': ep('POST', '/ads/campaigns', CreateCampaignInput, CreateCampaignResult),

  // -------------------------------------------------------------------- ai
  'ai.knowledge': ep('GET', '/ai/knowledge', Empty, z.array(KnowledgeItem)),
  'ai.createKnowledge': ep('POST', '/ai/knowledge', KnowledgeInput, KnowledgeItem),
  'ai.updateKnowledge': ep('PUT', '/ai/knowledge/:id', KnowledgeUpdateInput, KnowledgeItem),
  'ai.deleteKnowledge': ep('DELETE', '/ai/knowledge/:id', IdInput, Ok),
  'ai.settings': ep('GET', '/ai/settings', Empty, SupportSettings),
  'ai.updateSettings': ep('PUT', '/ai/settings', SupportSettings, SupportSettings),
  'ai.importDocument': ep('POST', '/ai/knowledge/document', FileInput, KnowledgeItem, 'upload'),
  'ai.testReply': ep('POST', '/ai/test', TestReplyInput, TestReply),
  'ai.providers': ep('GET', '/ai/providers', Empty, AiProviders),
  'ai.setModel': ep('PUT', '/ai/providers/:kind/model', SetModelInput, AiProviders),
  'ai.usage': ep('GET', '/ai/usage', z.object({ range: DateRange }), AiUsageReport),

  // ------------------------------------------------------- owner assistant
  'assistant.threads': ep('GET', '/assistant/threads', Empty, z.array(AssistantThread)),
  'assistant.messages': ep('GET', '/assistant/threads/:id/messages', IdInput, z.array(AssistantMessage)),
  'assistant.ask': ep('POST', '/assistant/ask', AssistantAskInput, AssistantAnswer),
  'assistant.deleteThread': ep('DELETE', '/assistant/threads/:id', IdInput, Ok),

  // ------------------------------------------------------------- analytics
  'analytics.report': ep('GET', '/analytics/report', AnalyticsQuery, AnalyticsReport),
  'analytics.export': ep('POST', '/analytics/export', ExportInput, FileOutput, 'download'),
  'analytics.costs': ep('GET', '/analytics/costs', Empty, CostSettings),
  'analytics.updateCosts': ep('PUT', '/analytics/costs', CostSettings, CostSettings),
  'analytics.productCosts': ep('GET', '/analytics/product-costs', z.object({ show: z.enum(['missing', 'all']) }), z.array(ProductCost)),
  'analytics.setProductCost': ep('PUT', '/analytics/product-costs/:variantId', SetProductCostInput, Ok),
  'analytics.expenses': ep('GET', '/analytics/expenses', Empty, z.array(Expense)),
  'analytics.createExpense': ep('POST', '/analytics/expenses', ExpenseInput, Expense),
  'analytics.updateExpense': ep('PUT', '/analytics/expenses/:id', ExpenseInput.safeExtend({ id: Id }), Expense),
  'analytics.deleteExpense': ep('DELETE', '/analytics/expenses/:id', IdInput, Ok),
  'analytics.insights': ep('GET', '/analytics/insights', Empty, Insights.nullable()),
  'analytics.generateInsights': ep('POST', '/analytics/insights', z.object({ range: DateRange }), Insights),

  // --------------------------------------------------------------- reports
  'reports.list': ep('GET', '/reports', Empty, z.array(ReportListItem)),
  'reports.get': ep('GET', '/reports/:id', IdInput, Report),
  'reports.generate': ep('POST', '/reports', GenerateReportInput, Report),
  'reports.export': ep('POST', '/reports/:id/export', ExportReportInput, FileOutput, 'download'),
  'reports.delete': ep('DELETE', '/reports/:id', IdInput, Ok),

  // ----------------------------------------------------------- automations
  'automations.list': ep('GET', '/automations', Empty, z.array(AutomationState)),
  'automations.setEnabled': ep('PUT', '/automations/:key/enabled', SetAutomationInput, AutomationState),
  'automations.updateConfig': ep('PUT', '/automations/:key/config', AutomationConfigInput, AutomationState),
  'automations.runs': ep('GET', '/automations/runs', RunsQuery, paged(AutomationRun)),
  'automations.overview': ep('GET', '/automations/overview', Empty, AutomationsOverview),
  'automations.setPaused': ep('PUT', '/automations/:key/paused', SetPausedInput, AutomationState),
  'automations.test': ep('POST', '/automations/:key/test', AutomationKeyInput, AutomationTestResult),
  'automations.retryRun': ep('POST', '/automations/runs/:id/retry', IdInput, AutomationRun),
  'automations.stopRun': ep('POST', '/automations/runs/:id/stop', IdInput, AutomationRun),
  'automations.settings': ep('GET', '/automations/settings', Empty, AutomationSettings),
  'automations.updateSettings': ep('PUT', '/automations/settings', AutomationSettings, AutomationSettings),
  'workflows.list': ep('GET', '/workflows', Empty, z.array(Workflow)),
  'workflows.create': ep('POST', '/workflows', WorkflowInput, Workflow),
  'workflows.update': ep('PUT', '/workflows/:id', UpdateWorkflowInput, Workflow),
  'workflows.delete': ep('DELETE', '/workflows/:id', WorkflowIdInput, Ok),
  'workflows.setEnabled': ep('PUT', '/workflows/:id/enabled', SetWorkflowEnabledInput, Workflow),
  'workflows.setPaused': ep('PUT', '/workflows/:id/paused', SetWorkflowPausedInput, Workflow),
  'workflows.test': ep('POST', '/workflows/test', WorkflowInput, AutomationTestResult),

  // ---------------------------------------------------------- integrations
  'integrations.list': ep('GET', '/integrations', Empty, z.array(Integration)),
  'integrations.connect': ep('POST', '/integrations/:kind/connect', ConnectInput, Integration),
  'integrations.disconnect': ep('POST', '/integrations/:kind/disconnect', KindInput, Integration),
  'integrations.setEnabled': ep('PUT', '/integrations/:kind/enabled', SetEnabledInput, Integration),
  'integrations.test': ep('POST', '/integrations/:kind/test', KindInput, TestResult),
  'integrations.activity': ep('GET', '/integrations/:kind/activity', KindInput, z.array(IntegrationActivity)),
  'integrations.choices': ep('GET', '/integrations/:kind/choices', KindInput, z.array(IntegrationChoice)),

  'whatsapp.routing': ep('GET', '/whatsapp/routing', Empty, WhatsAppRouting),
  'whatsapp.updateRouting': ep('PUT', '/whatsapp/routing', WhatsAppRouting, WhatsAppRouting),
  'whatsapp.accounts': ep('GET', '/whatsapp/baileys/accounts', Empty, z.array(BaileysAccount)),
  'whatsapp.addAccount': ep('POST', '/whatsapp/baileys/accounts', z.object({ label: z.string().trim().min(1, 'Name this number').max(60) }), PairingState),
  'whatsapp.pairing': ep('GET', '/whatsapp/baileys/accounts/:id/pairing', IdInput, PairingState),
  'whatsapp.reconnect': ep('POST', '/whatsapp/baileys/accounts/:id/reconnect', IdInput, PairingState),
  'whatsapp.removeAccount': ep('DELETE', '/whatsapp/baileys/accounts/:id', IdInput, Ok),

  // --------------------------------------------------------- notifications
  'notifications.settings': ep('GET', '/notifications/settings', Empty, OwnerNotificationSettings),
  'notifications.updateSettings': ep('PUT', '/notifications/settings', OwnerNotificationSettings, OwnerNotificationSettings),
  'notifications.sendTest': ep('POST', '/notifications/test', Empty, TestResult),
  'notifications.feed': ep('GET', '/notifications', Empty, z.array(AppNotification)),
  'notifications.markAllRead': ep('POST', '/notifications/read', Empty, Ok)
} as const

export type Contract = typeof contract
export type EndpointId = keyof Contract
export type InputOf<K extends EndpointId> = z.input<Contract[K]['input']>
export type OutputOf<K extends EndpointId> = z.output<Contract[K]['output']>

/** Fills `:param` placeholders from the input and returns the remaining fields. */
export function buildPath(path: string, input: Record<string, unknown>): { path: string; rest: Record<string, unknown> } {
  const rest = { ...input }
  const filled = path.replace(/:([a-zA-Z]+)/g, (_, name: string) => {
    const value = rest[name]
    if (value === undefined || value === null || value === '') throw new Error(`Missing path parameter "${name}"`)
    delete rest[name]
    return encodeURIComponent(String(value))
  })
  return { path: filled, rest }
}
