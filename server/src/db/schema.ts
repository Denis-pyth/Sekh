import {
  pgTable,
  text,
  timestamp,
  uuid,
  varchar,
  boolean,
  date,
  time,
  jsonb,
  bigint,
  primaryKey,
  uniqueIndex,
  index,
} from 'drizzle-orm/pg-core';
import type { AdapterAccountType } from '@auth/core/adapters';

// -----------------------------------------------------------------------------
// 1. AUTH.JS TABLES (Users, OAuth Accounts, Sessions, Verification)
// -----------------------------------------------------------------------------

export const users = pgTable('users', {
  id: uuid('id').defaultRandom().primaryKey(),
  name: varchar('name', { length: 255 }),
  email: varchar('email', { length: 255 }).unique(),
  emailVerified: timestamp('email_verified', { mode: 'date' }),
  image: text('image'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

export const accounts = pgTable(
  'accounts',
  {
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    type: varchar('type', { length: 50 }).$type<AdapterAccountType>().notNull(),
    provider: varchar('provider', { length: 50 }).notNull(),
    providerAccountId: varchar('provider_account_id', { length: 255 }).notNull(),
    refresh_token: text('refresh_token'),
    access_token: text('access_token'),
    expires_at: bigint('expires_at', { mode: 'number' }),
    token_type: varchar('token_type', { length: 50 }),
    scope: text('scope'),
    id_token: text('id_token'),
    session_state: text('session_state'),
  },
  (account) => [
    primaryKey({ columns: [account.provider, account.providerAccountId] }),
  ]
);

export const sessions = pgTable('sessions', {
  sessionToken: varchar('session_token', { length: 255 }).primaryKey(),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  expires: timestamp('expires', { mode: 'date' }).notNull(),
});

export const verificationTokens = pgTable(
  'verification_tokens',
  {
    identifier: varchar('identifier', { length: 255 }).notNull(),
    token: varchar('token', { length: 255 }).notNull(),
    expires: timestamp('expires', { mode: 'date' }).notNull(),
  },
  (vt) => [
    primaryKey({ columns: [vt.identifier, vt.token] }),
  ]
);

// -----------------------------------------------------------------------------
// 2. WORK LOGS & PROOF OF WORK
// -----------------------------------------------------------------------------

export interface ExtractedTodo {
  title: string;
  due_date?: string;
}

export const workLogs = pgTable('work_logs', {
  id: uuid('id').defaultRandom().primaryKey(),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  logDate: date('log_date').defaultNow().notNull(),
  rawText: text('raw_text').notNull(),
  statusUpdate: text('status_update').notNull(),
  accomplishments: jsonb('accomplishments').$type<string[]>().default([]).notNull(),
  blockers: jsonb('blockers').$type<string[]>().default([]).notNull(),
  nextSteps: jsonb('next_steps').$type<ExtractedTodo[]>().default([]).notNull(),
  source: varchar('source', { length: 20 }).$type<'voice' | 'text'>().default('text').notNull(),
  isCompiled: boolean('is_compiled').default(true).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

// -----------------------------------------------------------------------------
// 3. REMINDERS & ACTIONABLE TASKS
// -----------------------------------------------------------------------------

export const reminders = pgTable('reminders', {
  id: uuid('id').defaultRandom().primaryKey(),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  workLogId: uuid('work_log_id').references(() => workLogs.id, { onDelete: 'set null' }),
  title: varchar('title', { length: 500 }).notNull(),
  notes: text('notes'),
  dueDate: date('due_date'),
  dueTime: time('due_time'),
  isImportant: boolean('is_important').default(false).notNull(),
  isCompleted: boolean('is_completed').default(false).notNull(),
  completedAt: timestamp('completed_at', { withTimezone: true }),
  source: varchar('source', { length: 50 }).default('manual').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

// -----------------------------------------------------------------------------
// 4. THIRD-PARTY INTEGRATION CONNECTIONS (Jira, Notion, Slack)
// -----------------------------------------------------------------------------

export const integrationConnections = pgTable(
  'integration_connections',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    provider: varchar('provider', { length: 50 }).notNull(), // 'jira' | 'notion' | 'slack'
    accessToken: text('access_token').notNull(),
    refreshToken: text('refresh_token'),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    workspaceId: varchar('workspace_id', { length: 255 }),
    domain: varchar('domain', { length: 255 }),
    metadata: jsonb('metadata').$type<Record<string, unknown>>().default({}).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('idx_user_provider').on(table.userId, table.provider),
  ]
);

export type User = typeof users.$inferSelect;
export type WorkLog = typeof workLogs.$inferSelect;
export type Reminder = typeof reminders.$inferSelect;
export type IntegrationConnection = typeof integrationConnections.$inferSelect;

// -----------------------------------------------------------------------------
// 5. PROVIDER-AGNOSTIC SUBSCRIPTIONS & BILLING LEDGER
// -----------------------------------------------------------------------------

export const subscriptions = pgTable(
  'subscriptions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    plan: varchar('plan', { length: 32 }).default('free').notNull(), // 'free' | 'pro'
    status: varchar('status', { length: 32 }).default('active').notNull(), // 'active' | 'trialing' | 'past_due' | 'canceled' | 'expired' | 'incomplete'
    provider: varchar('provider', { length: 64 }).default('manual').notNull(), // open string: 'polar' | 'paystack' | 'paddle' | 'stripe' | 'manual' | ...
    billingMode: varchar('billing_mode', { length: 20 }).default('recurring').notNull(), // 'recurring' | 'pass'
    interval: varchar('interval', { length: 20 }).default('monthly').notNull(), // 'monthly' | 'annual'
    currency: varchar('currency', { length: 10 }).default('USD').notNull(),
    providerCustomerId: varchar('provider_customer_id', { length: 255 }),
    providerSubscriptionId: varchar('provider_subscription_id', { length: 255 }),
    providerReference: varchar('provider_reference', { length: 255 }),
    currentPeriodStart: timestamp('current_period_start', { withTimezone: true }),
    currentPeriodEnd: timestamp('current_period_end', { withTimezone: true }),
    cancelAtPeriodEnd: boolean('cancel_at_period_end').default(false).notNull(),
    metadata: jsonb('metadata').$type<Record<string, unknown>>().default({}).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('idx_subscriptions_user').on(table.userId),
    index('idx_subscriptions_provider_sub').on(table.provider, table.providerSubscriptionId),
    index('idx_subscriptions_provider_cust').on(table.provider, table.providerCustomerId),
  ]
);

export const billingEvents = pgTable(
  'billing_events',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    provider: varchar('provider', { length: 64 }).notNull(),
    providerEventId: varchar('provider_event_id', { length: 255 }).notNull(),
    eventType: varchar('event_type', { length: 100 }).notNull(),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'set null' }),
    payload: jsonb('payload').$type<Record<string, unknown>>().default({}).notNull(),
    processedAt: timestamp('processed_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('idx_billing_events_provider_event').on(table.provider, table.providerEventId),
  ]
);

// -----------------------------------------------------------------------------
// 6. PERSISTENT AI USAGE EVENTS (Signed-In Monthly & Guest 30-Day IP Quotas)
// -----------------------------------------------------------------------------

export const aiUsageEvents = pgTable(
  'ai_usage_events',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id').references(() => users.id, { onDelete: 'cascade' }),
    guestHash: varchar('guest_hash', { length: 64 }),
    kind: varchar('kind', { length: 32 }).notNull(), // 'capture' | 'transcribe' | 'report'
    monthKey: varchar('month_key', { length: 7 }).notNull(), // 'YYYY-MM'
    voiceCreditGroup: varchar('voice_credit_group', { length: 64 }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('idx_ai_usage_user_month_kind').on(table.userId, table.monthKey, table.kind),
    index('idx_ai_usage_guest_created').on(table.guestHash, table.createdAt),
  ]
);

export type SubscriptionRow = typeof subscriptions.$inferSelect;
export type BillingEventRow = typeof billingEvents.$inferSelect;
export type AiUsageEventRow = typeof aiUsageEvents.$inferSelect;
