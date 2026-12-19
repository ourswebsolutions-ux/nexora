import { Module, type DynamicModule } from '@nestjs/common'
import { APP_GUARD } from '@nestjs/core'
import type { Logger } from 'pino'
import { AdCopyService } from './ads/ad-copy.service'
import { AdsController } from './ads/ads.controller'
import { AdsService } from './ads/ads.service'
import { RecommendationsService } from './ads/recommendations.service'
import { AiController } from './ai/ai.controller'
import { AiService } from './ai/ai.service'
import { KnowledgeService } from './ai/knowledge.service'
import { SupportContextService } from './ai/support-context.service'
import { SupportService } from './ai/support.service'
import { AssistantService } from './ai/assistant.service'
import { OwnerLookups } from './ai/owner-lookups.service'
import { AnalyticsController } from './analytics/analytics.controller'
import { AnalyticsService } from './analytics/analytics.service'
import { AnalyticsDataService } from './analytics/data.service'
import { ReportsService } from './analytics/reports.service'
import { AnalyticsWriter } from './analytics/writer.service'
import { AuditService } from './audit/audit.service'
import { AuthController } from './auth/auth.controller'
import { AuthGuard } from './auth/auth.guard'
import { AuthService } from './auth/auth.service'
import { MailerService } from './auth/mailer.service'
import { RateLimitService } from './auth/rate-limit.service'
import { SessionsService } from './auth/sessions.service'
import { ActionsService } from './automations/actions.service'
import { AutomationEventsService } from './automations/automation-events.service'
import { AutomationsController } from './automations/automations.controller'
import { ContextService } from './automations/context.service'
import { AutomationEngine } from './automations/engine.service'
import { OrderRepliesService } from './automations/order-replies.service'
import { WorkflowsController } from './automations/workflows.controller'
import { BusinessController } from './business/business.controller'
import { CommerceController } from './commerce/commerce.controller'
import { OrdersService } from './commerce/orders.service'
import type { Config } from './config/env'
import { coreProviders } from './core/providers'
import { EventsService } from './events/events.service'
import { LiveHub } from './events/live-hub'
import { CredentialsService } from './integrations/credentials.service'
import { IntegrationsController } from './integrations/integrations.controller'
import { IntegrationLogService } from './integrations/integration-log.service'
import { IntegrationsService } from './integrations/integrations.service'
import { MetaAdsService } from './integrations/meta/meta-ads.service'
import { ShopifyService } from './integrations/shopify/shopify.service'
import { WebhookEventsService } from './integrations/webhooks/webhook-events.service'
import { WebhooksController } from './integrations/webhooks/webhooks.controller'
import { BaileysService } from './messaging/channels/baileys.service'
import { MetaMessagingService } from './messaging/channels/meta-messaging.service'
import { WhatsAppAccountsService } from './messaging/channels/whatsapp-accounts.service'
import { InboxService } from './messaging/inbox.service'
import { MessagingController } from './messaging/messaging.controller'
import { MessagingService } from './messaging/messaging.service'
import { NotificationsService } from './notifications/notifications.service'
import { JOB_QUEUE, type JobQueue } from './queue/job-queue'
import { NoQueue } from './queue/sidequest-queue'
import { WorkerRequestsService } from './queue/worker-requests.service'
import { SettingsController } from './settings/settings.controller'
import { SettingsService } from './settings/settings.service'
import { SystemController } from './system/system.controller'

/** Services shared by the api, the worker and the CLI. */
const services = [
  AuditService,
  RateLimitService,
  SessionsService,
  MailerService,
  AuthService,
  SettingsService,
  CredentialsService,
  IntegrationLogService,
  ShopifyService,
  MetaAdsService,
  WebhookEventsService,
  IntegrationsService,
  OrdersService,
  AdsService,
  RecommendationsService,
  EventsService,
  // Phase 4: automations
  AutomationEventsService,
  MessagingService,
  NotificationsService,
  ContextService,
  ActionsService,
  AutomationEngine,
  // Phase 5: AI, conversations, channels
  AiService,
  KnowledgeService,
  SupportContextService,
  SupportService,
  OrderRepliesService,
  InboxService,
  MetaMessagingService,
  WhatsAppAccountsService,
  WorkerRequestsService,
  BaileysService,
  AnalyticsDataService,
  AnalyticsService,
  AnalyticsWriter,
  ReportsService,
  AdCopyService,
  OwnerLookups,
  AssistantService
]

@Module({})
export class ApiModule {
  static register(config: Config, logger: Logger, queue: JobQueue): DynamicModule {
    return {
      module: ApiModule,
      controllers: [AuthController, BusinessController, IntegrationsController, AutomationsController, WorkflowsController, SettingsController, SystemController, CommerceController, AdsController, MessagingController, AiController, AnalyticsController, WebhooksController],
      providers: [...coreProviders(config, logger), ...services, LiveHub, { provide: JOB_QUEUE, useValue: queue }, { provide: APP_GUARD, useClass: AuthGuard }]
    }
  }
}

/** Worker and CLI: no HTTP, same services. The worker passes its queue; the CLI has none. */
@Module({})
export class ServicesModule {
  static register(config: Config, logger: Logger, queue: JobQueue = new NoQueue()): DynamicModule {
    return { module: ServicesModule, providers: [...coreProviders(config, logger), ...services, { provide: JOB_QUEUE, useValue: queue }] }
  }
}
