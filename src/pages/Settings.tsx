import { useState, useEffect } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  LogOut,
  LogIn,
  FileText,
  Briefcase,
  Send,
  Calendar,
  Hash,
  Database,
  FolderKanban,
  Unlink,
  ShieldCheck,
  Sun,
  Moon,
  Monitor,
  Download,
  Layers,
  Lock,
  Trash2,
  Loader2,
  ExternalLink,
} from 'lucide-react';
import { useAuth } from '../hooks/useAuth';
import { useBilling, emitBillingUpdated, formatResetCountdown } from '../hooks/useBilling';
import { useTheme, type ThemePreference } from '../hooks/useTheme';
import { useWorkJournal } from '../features/journal/useWorkJournal';
import { ModalDialog } from '../components/ModalDialog';
import { InlineNotice } from '../components/InlineNotice';
import { toFriendlyError } from '../lib/friendlyError';
import {
  buildJournalMarkdown,
  exportAsMarkdown,
  exportAsPdf,
  exportAsWordDoc,
} from '../lib/exportDocument';
import {
  useIntegrationConfig,
  type SlackChannelOption,
  type NotionDatabaseOption,
  type JiraProjectOption,
} from '../hooks/useIntegrationConfig';

const API_BASE_URL = import.meta.env.VITE_API_URL || 'http://localhost:5000';

function formatOAuthNotice(toolName: string, status: string): string {
  switch (status) {
    case 'connected':
      return `${toolName} connected. Choose your target below to sync in one click.`;
    case 'upgrade_required':
      return `Free accounts include 1 active integration. Upgrade to SEKH Pro to connect ${toolName} alongside your existing integration.`;
    case 'signin_required':
      return `Please sign in before connecting ${toolName}.`;
    case 'unconfigured':
      return `${toolName} OAuth is not configured on this server yet.`;
    case 'db_offline':
      return `Database is currently offline — unable to save your ${toolName} connection.`;
    case 'cancelled':
      return `${toolName} connection was cancelled.`;
    default:
      return `Could not complete ${toolName} connection. Please try again.`;
  }
}

function formatBillingDate(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

export function Settings() {
  const [searchParams, setSearchParams] = useSearchParams();
  const { user, isAnonymous, isAuthenticated, signOut } = useAuth();
  const {
    status: billingStatus,
    isPro,
    maxVoiceSeconds,
    openUpgradeModal,
    refreshBilling,
    verifyPayment,
    openBillingPortal,
    canUseExport,
  } = useBilling();
  const { preference, setPreference } = useTheme();
  const { logs } = useWorkJournal();
  const {
    slackConnection,
    notionConnection,
    jiraConnection,
    googleCalendarConnection,
    refreshSlackConnection,
    refreshNotionConnection,
    refreshJiraConnection,
    refreshGoogleCalendarConnection,
    startSlackOAuth,
    fetchSlackChannels,
    selectSlackChannel,
    disconnectSlack,
    startNotionOAuth,
    fetchNotionDatabases,
    selectNotionDatabase,
    disconnectNotion,
    startJiraOAuth,
    fetchJiraProjects,
    selectJiraTarget,
    disconnectJira,
    startGoogleCalendarOAuth,
    disconnectGoogleCalendar,
  } = useIntegrationConfig();

  const [configNotion, setConfigNotion] = useState(false);
  const [configJira, setConfigJira] = useState(false);
  const [configSlack, setConfigSlack] = useState(false);

  const [slackChannels, setSlackChannels] = useState<SlackChannelOption[]>([]);
  const [loadingSlackChannels, setLoadingSlackChannels] = useState(false);

  const [notionDatabases, setNotionDatabases] = useState<NotionDatabaseOption[]>([]);
  const [loadingNotionDbs, setLoadingNotionDbs] = useState(false);

  const [jiraProjects, setJiraProjects] = useState<JiraProjectOption[]>([]);
  const [loadingJiraProjects, setLoadingJiraProjects] = useState(false);

  const [banners, setBanners] = useState<{
    notion?: string;
    jira?: string;
    slack?: string;
    gcal?: string;
  }>({});
  const [exportNotice, setExportNotice] = useState<string | null>(null);
  const [billingNotice, setBillingNotice] = useState<{
    tone: 'info' | 'error';
    message: string;
  } | null>(null);
  const [portalLoading, setPortalLoading] = useState(false);

  // Self-serve account deletion dialog state
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [deleteConfirmText, setDeleteConfirmText] = useState('');
  const [deletingAccount, setDeletingAccount] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  // Handle billing redirect return (?billing=verify|success|cancelled)
  useEffect(() => {
    const billingParam = searchParams.get('billing');
    if (!billingParam) return;

    const providerParam = searchParams.get('provider') || 'paystack';
    const referenceParam = searchParams.get('reference') || searchParams.get('trxref') || '';

    const nextParams = new URLSearchParams(searchParams);
    nextParams.delete('billing');
    nextParams.delete('provider');
    nextParams.delete('reference');
    nextParams.delete('trxref');
    nextParams.delete('checkout_id');
    setSearchParams(nextParams, { replace: true });

    if (billingParam === 'cancelled') {
      setBillingNotice({
        tone: 'info',
        message: 'Checkout was cancelled. Your current plan has not changed.',
      });
      return;
    }

    if (billingParam === 'verify' && referenceParam) {
      setBillingNotice({
        tone: 'info',
        message: 'Confirming your payment…',
      });
      verifyPayment(providerParam, referenceParam)
        .then((res) => {
          setBillingNotice({
            tone: 'info',
            message: res.message,
          });
        })
        .catch((err) => {
          setBillingNotice({
            tone: 'error',
            message: toFriendlyError(
              err,
              'Could not verify payment right now. Refresh in a moment to check your Pro status.'
            ),
          });
        });
      return;
    }

    if (billingParam === 'success') {
      setBillingNotice({
        tone: 'info',
        message: 'Checkout complete — refreshing your SEKH Pro status.',
      });
      void refreshBilling();
    }
  }, [searchParams, setSearchParams, verifyPayment, refreshBilling]);

  // Handle OAuth callback query parameters (?slack=..., ?notion=..., ?jira=..., ?gcal=...)
  useEffect(() => {
    const slackParam = searchParams.get('slack');
    const notionParam = searchParams.get('notion');
    const jiraParam = searchParams.get('jira');
    const gcalParam = searchParams.get('gcal');

    if (!slackParam && !notionParam && !jiraParam && !gcalParam) return;

    const nextBanners: typeof banners = {};
    let hitUpgradeGate: string | null = null;
    if (slackParam) {
      setConfigSlack(true);
      nextBanners.slack = formatOAuthNotice('Slack', slackParam);
      if (slackParam === 'connected') {
        refreshSlackConnection();
        emitBillingUpdated();
      }
      if (slackParam === 'upgrade_required') hitUpgradeGate = nextBanners.slack;
      searchParams.delete('slack');
    }
    if (notionParam) {
      setConfigNotion(true);
      nextBanners.notion = formatOAuthNotice('Notion', notionParam);
      if (notionParam === 'connected') {
        refreshNotionConnection();
        emitBillingUpdated();
      }
      if (notionParam === 'upgrade_required') hitUpgradeGate = nextBanners.notion;
      searchParams.delete('notion');
    }
    if (jiraParam) {
      setConfigJira(true);
      nextBanners.jira = formatOAuthNotice('Jira Cloud', jiraParam);
      if (jiraParam === 'connected') {
        refreshJiraConnection();
        emitBillingUpdated();
      }
      if (jiraParam === 'upgrade_required') hitUpgradeGate = nextBanners.jira;
      searchParams.delete('jira');
    }
    if (gcalParam) {
      nextBanners.gcal = formatOAuthNotice('Google Calendar', gcalParam);
      if (gcalParam === 'connected') {
        refreshGoogleCalendarConnection();
        emitBillingUpdated();
      }
      if (gcalParam === 'upgrade_required') hitUpgradeGate = nextBanners.gcal;
      searchParams.delete('gcal');
    }

    setBanners((prev) => ({ ...prev, ...nextBanners }));
    setSearchParams(searchParams, { replace: true });
    if (hitUpgradeGate) {
      openUpgradeModal({ reason: hitUpgradeGate, feature: 'integrations' });
    }
  }, [
    searchParams,
    setSearchParams,
    refreshSlackConnection,
    refreshNotionConnection,
    refreshJiraConnection,
    refreshGoogleCalendarConnection,
    openUpgradeModal,
  ]);

  useEffect(() => {
    if (!configSlack || !slackConnection.connected) return;
    let cancelled = false;
    setLoadingSlackChannels(true);
    fetchSlackChannels()
      .then((list) => {
        if (!cancelled) setSlackChannels(list);
      })
      .finally(() => {
        if (!cancelled) setLoadingSlackChannels(false);
      });
    return () => {
      cancelled = true;
    };
  }, [configSlack, slackConnection.connected, fetchSlackChannels]);

  useEffect(() => {
    if (!configNotion || !notionConnection.connected) return;
    let cancelled = false;
    setLoadingNotionDbs(true);
    fetchNotionDatabases()
      .then((list) => {
        if (!cancelled) setNotionDatabases(list);
      })
      .finally(() => {
        if (!cancelled) setLoadingNotionDbs(false);
      });
    return () => {
      cancelled = true;
    };
  }, [configNotion, notionConnection.connected, fetchNotionDatabases]);

  useEffect(() => {
    if (!configJira || !jiraConnection.connected || !jiraConnection.cloudId) return;
    let cancelled = false;
    setLoadingJiraProjects(true);
    fetchJiraProjects(jiraConnection.cloudId)
      .then((list) => {
        if (!cancelled) setJiraProjects(list);
      })
      .finally(() => {
        if (!cancelled) setLoadingJiraProjects(false);
      });
    return () => {
      cancelled = true;
    };
  }, [configJira, jiraConnection.connected, jiraConnection.cloudId, fetchJiraProjects]);

  const handleExportJson = () => {
    const blob = new Blob([JSON.stringify(logs, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `sekh-backup-${new Date().toISOString().split('T')[0]}.json`;
    a.click();
    URL.revokeObjectURL(url);
    setExportNotice(`Exported ${logs.length} journal entries as JSON.`);
    setTimeout(() => setExportNotice(null), 3500);
  };

  const handleExportPdf = () => {
    if (!canUseExport('pdf')) {
      openUpgradeModal({
        reason:
          '1-click Vector PDF and Word (.doc) exports are included in SEKH Pro. Markdown (.md) and JSON backup are always free.',
        feature: 'exports',
      });
      return;
    }
    const md = buildJournalMarkdown(logs);
    exportAsPdf({
      title: 'Work Journal',
      subtitle: `${logs.length} documented ${logs.length === 1 ? 'entry' : 'entries'}`,
      markdown: md,
    });
  };

  const handleExportWord = () => {
    if (!canUseExport('word')) {
      openUpgradeModal({
        reason:
          '1-click Vector PDF and Word (.doc) exports are included in SEKH Pro. Markdown (.md) and JSON backup are always free.',
        feature: 'exports',
      });
      return;
    }
    const md = buildJournalMarkdown(logs);
    exportAsWordDoc({
      filename: `sekh-work-journal-${new Date().toISOString().split('T')[0]}.doc`,
      title: 'Work Journal',
      subtitle: `${logs.length} documented ${logs.length === 1 ? 'entry' : 'entries'}`,
      markdown: md,
    });
    setExportNotice(`Exported ${logs.length} journal entries as Word (.doc).`);
    setTimeout(() => setExportNotice(null), 3500);
  };

  const connectedIntegrationCount = [
    notionConnection.connected,
    slackConnection.connected,
    jiraConnection.connected,
    googleCalendarConnection.connected,
  ].filter(Boolean).length;

  const isAtFreeIntegrationLimit =
    isAuthenticated &&
    !isPro &&
    connectedIntegrationCount >= billingStatus.limits.maxActiveIntegrations;

  const handleConnectIntegration = (toolName: string, alreadyConnected: boolean, startFn: () => void) => {
    if (!alreadyConnected && isAtFreeIntegrationLimit) {
      openUpgradeModal({
        reason: `Free accounts include ${billingStatus.limits.maxActiveIntegrations} active integration. Upgrade to SEKH Pro to connect ${toolName} alongside your existing integration.`,
        feature: 'integrations',
      });
      return;
    }
    startFn();
  };

  const handleDisconnectAndRefresh = async (disconnectFn: () => Promise<void>) => {
    await disconnectFn();
    emitBillingUpdated();
  };

  const handleOpenPortal = async () => {
    setPortalLoading(true);
    setBillingNotice(null);
    try {
      await openBillingPortal();
    } catch (err) {
      setBillingNotice({
        tone: 'error',
        message: toFriendlyError(err, 'Could not open your billing portal right now.'),
      });
      setPortalLoading(false);
    }
  };

  const handleDeleteAccount = async () => {
    if (deleteConfirmText.trim() !== 'DELETE') return;
    setDeletingAccount(true);
    setDeleteError(null);
    try {
      const res = await fetch(`${API_BASE_URL}/api/account`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ confirm: 'DELETE' }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(toFriendlyError(data.error, 'Could not delete your account right now.'));
      }
      setDeleteDialogOpen(false);
      await signOut();
      window.location.href = '/';
    } catch (err) {
      setDeleteError(toFriendlyError(err, 'Could not delete your account right now.'));
      setDeletingAccount(false);
    }
  };

  const handleExportMarkdown = () => {
    const md = buildJournalMarkdown(logs);
    exportAsMarkdown(`sekh-journal-${new Date().toISOString().split('T')[0]}.md`, md);
    setExportNotice(`Exported ${logs.length} journal entries as Markdown.`);
    setTimeout(() => setExportNotice(null), 3500);
  };

  const themeOptions: { id: ThemePreference; label: string; icon: typeof Sun }[] = [
    { id: 'light', label: 'Light', icon: Sun },
    { id: 'dark', label: 'Dark', icon: Moon },
    { id: 'system', label: 'System', icon: Monitor },
  ];

  const userInitial = (user?.name || user?.email || 'G').charAt(0).toUpperCase();

  return (
    <div className="max-w-[960px] mx-auto px-4 sm:px-8 py-6 lg:py-8 space-y-8">
      {/* Header: Settings + Light / Dark / System Segmented Toggle */}
      <header className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <h1 className="text-[24px] font-semibold tracking-[-0.025em] text-ink">
          Settings
        </h1>

        <div
          role="radiogroup"
          aria-label="Theme preference"
          className="inline-flex items-center p-0.5 rounded-[8px] bg-surface-2 border border-line w-fit"
        >
          {themeOptions.map(({ id, label, icon: Icon }) => {
            const selected = preference === id;
            return (
              <button
                key={id}
                type="button"
                role="radio"
                aria-checked={selected}
                onClick={() => setPreference(id)}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[6px] text-[12.5px] transition-colors cursor-pointer ${
                  selected
                    ? 'bg-surface text-ink font-semibold shadow-sm'
                    : 'text-ink-muted hover:text-ink font-medium'
                }`}
              >
                <Icon className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{label}</span>
              </button>
            );
          })}
        </div>
      </header>

      {/* Account Summary Strip */}
      <section className="rounded-[10px] bg-surface border border-line p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-center gap-3.5 min-w-0">
          <span className="w-11 h-11 rounded-full bg-accent-bg border border-accent-border text-accent font-semibold text-[16px] flex items-center justify-center shrink-0">
            {userInitial}
          </span>
          <div className="min-w-0">
            <p className="text-[15px] font-semibold text-ink truncate">
              {isAnonymous || !user ? 'Guest mode (local-first)' : user.name || 'Signed in'}
            </p>
            <p className="text-[13px] text-ink-muted mt-0.5 leading-snug">
              {isAnonymous || !user ? (
                <>
                  <span className="sekh-tabular">{logs.length}</span> local{' '}
                  {logs.length === 1 ? 'entry' : 'entries'} · sign in free to sync across devices
                </>
              ) : (
                <>
                  {user.email || 'Account connected'} ·{' '}
                  <span className="sekh-tabular">{logs.length}</span>{' '}
                  {logs.length === 1 ? 'entry' : 'entries'}
                </>
              )}
            </p>
          </div>
        </div>

        {isAnonymous || !user ? (
          <Link
            to="/auth"
            className="inline-flex items-center justify-center gap-2 h-9 px-4 rounded-[8px] bg-cta-bg hover:bg-accent-hover text-cta-fg text-[13px] font-semibold transition-colors shrink-0"
          >
            <LogIn className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Sign in free</span>
          </Link>
        ) : (
          <button
            type="button"
            onClick={signOut}
            className="inline-flex items-center justify-center gap-2 h-9 px-4 rounded-[8px] border border-line bg-surface hover:bg-danger-bg hover:text-danger hover:border-danger/30 text-[13px] font-medium text-ink transition-colors cursor-pointer shrink-0"
          >
            <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Sign out</span>
          </button>
        )}
      </section>

      {/* Plan & Monthly Usage */}
      <section className="rounded-[10px] bg-surface border border-line p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="space-y-0.5">
            <div className="flex items-center gap-2">
              <Layers className="w-4 h-4 text-accent" aria-hidden="true" />
              <h2 className="text-[14.5px] font-semibold text-ink">
                {isPro ? 'SEKH Pro' : isAuthenticated ? 'Free plan' : 'Guest mode'}
              </h2>
            </div>
            <p className="text-[13px] text-ink-muted">
              {isPro ? (
                billingStatus.subscription?.currentPeriodEnd ? (
                  billingStatus.subscription.billingMode === 'pass' ? (
                    <>
                      Pro pass active until{' '}
                      <span className="text-ink font-medium">
                        {formatBillingDate(billingStatus.subscription.currentPeriodEnd)}
                      </span>{' '}
                      (no auto-debit)
                    </>
                  ) : billingStatus.subscription.cancelAtPeriodEnd ? (
                    <>
                      Cancels on{' '}
                      <span className="text-ink font-medium">
                        {formatBillingDate(billingStatus.subscription.currentPeriodEnd)}
                      </span>
                    </>
                  ) : (
                    <>
                      Renews on{' '}
                      <span className="text-ink font-medium">
                        {formatBillingDate(billingStatus.subscription.currentPeriodEnd)}
                      </span>
                    </>
                  )
                ) : (
                  'All Pro AI limits, report formats, exports, and workspace integrations unlocked.'
                )
              ) : isAuthenticated ? (
                <>
                  Daily captures reset{' '}
                  <span className="text-ink font-medium">
                    {formatResetCountdown(billingStatus.usage.dailyResetsAt)}
                  </span>
                  , weekly resets Monday, reports reset{' '}
                  <span className="text-ink font-medium">
                    {formatBillingDate(billingStatus.usage.monthlyResetsAt) || '1st of next month'}
                  </span>
                  . Manual notes &amp; reminders are unlimited.
                </>
              ) : (
                'Sign in free for 2 AI captures/day (5/week), 3-min voice notes, 4 reports/month, and cloud sync.'
              )}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {isPro && billingStatus.subscription?.canManagePortal ? (
              <button
                type="button"
                onClick={handleOpenPortal}
                disabled={portalLoading}
                className="inline-flex items-center justify-center gap-1.5 h-9 px-3.5 rounded-[8px] border border-line bg-surface hover:bg-surface-2 text-[13px] font-medium text-ink transition-colors cursor-pointer disabled:opacity-60"
              >
                {portalLoading ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <ExternalLink className="w-3.5 h-3.5 text-ink-muted" aria-hidden="true" />
                )}
                <span>Manage subscription</span>
              </button>
            ) : isPro ? (
              <button
                type="button"
                onClick={() => openUpgradeModal()}
                className="inline-flex items-center justify-center gap-1.5 h-9 px-3.5 rounded-[8px] border border-line bg-surface hover:bg-surface-2 text-[13px] font-medium text-ink transition-colors cursor-pointer"
              >
                <span>Extend Pro pass</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => openUpgradeModal()}
                className="inline-flex items-center justify-center gap-1.5 h-9 px-4 rounded-[8px] bg-cta-bg hover:bg-accent-hover text-cta-fg text-[13px] font-semibold transition-colors cursor-pointer"
              >
                <span>Upgrade to Pro</span>
              </button>
            )}
          </div>
        </div>

        {billingNotice && (
          <InlineNotice
            tone={billingNotice.tone}
            message={billingNotice.message}
            onDismiss={() => setBillingNotice(null)}
            autoDismissMs={billingNotice.tone === 'info' ? 7000 : 0}
          />
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 pt-1">
          {[
            {
              label: isAuthenticated ? 'AI captures today' : 'Guest AI tries (30d)',
              used: billingStatus.usage.aiCapturesUsedToday,
              limit: billingStatus.usage.aiCapturesDailyLimit,
              caption: isAuthenticated
                ? `Resets ${formatResetCountdown(billingStatus.usage.dailyResetsAt)}`
                : 'Sign in free for 2/day',
            },
            {
              label: 'AI captures this week',
              used: billingStatus.usage.aiCapturesUsedThisWeek,
              limit: billingStatus.usage.aiCapturesWeeklyLimit,
              caption: isAuthenticated ? 'Resets Monday' : 'Sign in free for 5/week',
            },
            {
              label: 'AI reports this month',
              used: billingStatus.usage.aiReportsUsed,
              limit: billingStatus.usage.aiReportsLimit,
              caption: isAuthenticated
                ? `Up to ${billingStatus.limits.maxReportWindowDays ?? '∞'}d · resets ${
                    formatBillingDate(billingStatus.usage.monthlyResetsAt) || '1st'
                  }`
                : 'Sign in free for 4/mo',
            },
            {
              label: 'Active integrations',
              used: isAuthenticated ? connectedIntegrationCount : 0,
              limit: billingStatus.limits.maxActiveIntegrations,
              caption: `${Math.round(maxVoiceSeconds / 60)}m voice note cap`,
            },
          ].map((meter) => {
            const pct =
              meter.limit > 0 ? Math.min(100, Math.round((meter.used / meter.limit) * 100)) : 0;
            return (
              <div
                key={meter.label}
                className="rounded-[8px] bg-canvas border border-line-subtle px-3.5 py-3 space-y-2"
              >
                <div className="flex items-center justify-between gap-2 text-[12px]">
                  <span className="text-ink-secondary">{meter.label}</span>
                  <span className="sekh-tabular font-semibold text-ink">
                    {meter.used} / {meter.limit}
                  </span>
                </div>
                <div className="h-1.5 w-full rounded-full bg-surface-2 overflow-hidden">
                  <div
                    className="h-full rounded-full bg-accent transition-[width] duration-300"
                    style={{ width: `${pct}%` }}
                  />
                </div>
                <p className="text-[11px] text-ink-muted">{meter.caption}</p>
              </div>
            );
          })}
        </div>
      </section>

      {/* 2x2 Grid of Encrypted OAuth Integration Cards */}
      <section className="space-y-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <h2 className="text-[13.5px] font-semibold text-ink">Integrations</h2>
            {isAuthenticated && !isPro && (
              <span className="sekh-tabular text-[12px] text-ink-muted">
                {connectedIntegrationCount} of {billingStatus.limits.maxActiveIntegrations} active on Free
              </span>
            )}
          </div>
          <span className="inline-flex items-center gap-1.5 text-[12px] text-ink-muted">
            <ShieldCheck className="w-3.5 h-3.5 text-accent" aria-hidden="true" />
            <span>Encrypted OAuth 2.0</span>
          </span>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {/* Notion */}
          <article className="rounded-[10px] bg-surface border border-line p-5 flex flex-col justify-between gap-4">
            <div className="space-y-3">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <span className="w-9 h-9 rounded-[8px] bg-surface-2 border border-line text-ink flex items-center justify-center shrink-0">
                    <FileText className="w-4 h-4" aria-hidden="true" />
                  </span>
                  <div className="min-w-0">
                    <h3 className="text-[14px] font-semibold text-ink">Notion</h3>
                    <p
                      className={`text-[12px] ${
                        notionConnection.connected ? 'text-accent font-medium' : 'text-ink-muted'
                      }`}
                    >
                      {notionConnection.connected
                        ? `Connected · ${notionConnection.workspaceName || 'Workspace'}`
                        : 'Not connected'}
                    </p>
                  </div>
                </div>
              </div>

              <p className="text-[13px] text-ink-secondary leading-relaxed">
                {notionConnection.connected && notionConnection.databaseName
                  ? `Saving daily logs to "${notionConnection.databaseName}".`
                  : 'Save formatted daily work logs directly into a Notion database.'}
              </p>

              {banners.notion && (
                <p className="px-3 py-2 rounded-[6px] bg-accent-bg border border-accent-border text-[12.5px] text-accent">
                  {banners.notion}
                </p>
              )}

              {configNotion && notionConnection.connected && (
                <div className="pt-2 border-t border-line-subtle space-y-1.5">
                  <label
                    htmlFor="notion-db-select"
                    className="flex items-center gap-1.5 text-[12px] font-medium text-ink-secondary"
                  >
                    <Database className="w-3.5 h-3.5 text-accent" aria-hidden="true" />
                    <span>Target database</span>
                  </label>
                  {loadingNotionDbs ? (
                    <p className="text-[12.5px] text-ink-muted">Loading databases…</p>
                  ) : notionDatabases.length > 0 ? (
                    <select
                      id="notion-db-select"
                      value={notionConnection.databaseId || ''}
                      onChange={(e) => {
                        const selected = notionDatabases.find((d) => d.id === e.target.value);
                        if (selected) selectNotionDatabase(selected.id, selected.title);
                      }}
                      className="w-full h-9 px-2.5 rounded-[6px] bg-canvas border border-line text-[12.5px] text-ink"
                    >
                      <option value="" disabled>
                        Select a Notion database…
                      </option>
                      {notionDatabases.map((dbItem) => (
                        <option key={dbItem.id} value={dbItem.id}>
                          {dbItem.title}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <p className="text-[12px] text-ink-muted">
                      No databases shared yet. Reconnect and select at least one database.
                    </p>
                  )}
                </div>
              )}
            </div>

            <div className="flex items-center gap-2 pt-2 border-t border-line-subtle">
              {notionConnection.connected ? (
                <>
                  <button
                    type="button"
                    onClick={() => setConfigNotion((v) => !v)}
                    className="h-8 px-3 rounded-[6px] border border-line bg-surface hover:bg-surface-2 text-[12.5px] font-medium text-ink cursor-pointer"
                  >
                    {configNotion ? 'Done' : 'Change target'}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDisconnectAndRefresh(disconnectNotion)}
                    className="ml-auto inline-flex items-center gap-1 h-8 px-2.5 rounded-[6px] text-[12px] font-medium text-ink-muted hover:text-danger hover:bg-danger-bg cursor-pointer"
                  >
                    <Unlink className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Disconnect</span>
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => handleConnectIntegration('Notion', false, startNotionOAuth)}
                  className={`inline-flex items-center gap-1.5 h-8 px-3.5 rounded-[6px] text-[12.5px] font-semibold transition-colors cursor-pointer ${
                    isAtFreeIntegrationLimit
                      ? 'border border-line bg-surface hover:bg-surface-2 text-ink'
                      : 'bg-cta-bg hover:bg-accent-hover text-cta-fg'
                  }`}
                >
                  {isAtFreeIntegrationLimit && <Lock className="w-3 h-3 text-ink-muted" aria-hidden="true" />}
                  <span>{isAtFreeIntegrationLimit ? 'Unlock with Pro' : 'Connect'}</span>
                </button>
              )}
            </div>
          </article>

          {/* Slack */}
          <article className="rounded-[10px] bg-surface border border-line p-5 flex flex-col justify-between gap-4">
            <div className="space-y-3">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <span className="w-9 h-9 rounded-[8px] bg-surface-2 border border-line text-ink flex items-center justify-center shrink-0">
                    <Send className="w-4 h-4" aria-hidden="true" />
                  </span>
                  <div className="min-w-0">
                    <h3 className="text-[14px] font-semibold text-ink">Slack</h3>
                    <p
                      className={`text-[12px] ${
                        slackConnection.connected ? 'text-accent font-medium' : 'text-ink-muted'
                      }`}
                    >
                      {slackConnection.connected
                        ? `Connected · ${slackConnection.teamName || 'Workspace'}`
                        : 'Not connected'}
                    </p>
                  </div>
                </div>
              </div>

              <p className="text-[13px] text-ink-secondary leading-relaxed">
                {slackConnection.connected && slackConnection.channelName
                  ? `Posting standups to #${slackConnection.channelName.replace(/^#/, '')}.`
                  : 'Post compiled daily standups to any Slack channel in one click.'}
              </p>

              {banners.slack && (
                <p className="px-3 py-2 rounded-[6px] bg-accent-bg border border-accent-border text-[12.5px] text-accent">
                  {banners.slack}
                </p>
              )}

              {configSlack && slackConnection.connected && (
                <div className="pt-2 border-t border-line-subtle space-y-1.5">
                  <label
                    htmlFor="slack-channel-select"
                    className="flex items-center gap-1.5 text-[12px] font-medium text-ink-secondary"
                  >
                    <Hash className="w-3.5 h-3.5 text-accent" aria-hidden="true" />
                    <span>Target channel</span>
                  </label>
                  {loadingSlackChannels ? (
                    <p className="text-[12.5px] text-ink-muted">Loading channels…</p>
                  ) : slackChannels.length > 0 ? (
                    <select
                      id="slack-channel-select"
                      value={slackConnection.channelId || ''}
                      onChange={(e) => {
                        const selected = slackChannels.find((c) => c.id === e.target.value);
                        if (selected) selectSlackChannel(selected.id, selected.name);
                      }}
                      className="w-full h-9 px-2.5 rounded-[6px] bg-canvas border border-line text-[12.5px] text-ink"
                    >
                      <option value="" disabled>
                        Select a Slack channel…
                      </option>
                      {slackChannels.map((ch) => (
                        <option key={ch.id} value={ch.id}>
                          {ch.isPrivate ? 'Private: ' : '#'}
                          {ch.name}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <p className="text-[12px] text-ink-muted">
                      Using default channel granted during authorization.
                    </p>
                  )}
                </div>
              )}
            </div>

            <div className="flex items-center gap-2 pt-2 border-t border-line-subtle">
              {slackConnection.connected ? (
                <>
                  <button
                    type="button"
                    onClick={() => setConfigSlack((v) => !v)}
                    className="h-8 px-3 rounded-[6px] border border-line bg-surface hover:bg-surface-2 text-[12.5px] font-medium text-ink cursor-pointer"
                  >
                    {configSlack ? 'Done' : 'Change channel'}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDisconnectAndRefresh(disconnectSlack)}
                    className="ml-auto inline-flex items-center gap-1 h-8 px-2.5 rounded-[6px] text-[12px] font-medium text-ink-muted hover:text-danger hover:bg-danger-bg cursor-pointer"
                  >
                    <Unlink className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Disconnect</span>
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => handleConnectIntegration('Slack', false, startSlackOAuth)}
                  className={`inline-flex items-center gap-1.5 h-8 px-3.5 rounded-[6px] text-[12.5px] font-semibold transition-colors cursor-pointer ${
                    isAtFreeIntegrationLimit
                      ? 'border border-line bg-surface hover:bg-surface-2 text-ink'
                      : 'bg-cta-bg hover:bg-accent-hover text-cta-fg'
                  }`}
                >
                  {isAtFreeIntegrationLimit && <Lock className="w-3 h-3 text-ink-muted" aria-hidden="true" />}
                  <span>{isAtFreeIntegrationLimit ? 'Unlock with Pro' : 'Connect'}</span>
                </button>
              )}
            </div>
          </article>

          {/* Jira Cloud */}
          <article className="rounded-[10px] bg-surface border border-line p-5 flex flex-col justify-between gap-4">
            <div className="space-y-3">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <span className="w-9 h-9 rounded-[8px] bg-surface-2 border border-line text-ink flex items-center justify-center shrink-0">
                    <Briefcase className="w-4 h-4" aria-hidden="true" />
                  </span>
                  <div className="min-w-0">
                    <h3 className="text-[14px] font-semibold text-ink">Jira Cloud</h3>
                    <p
                      className={`text-[12px] ${
                        jiraConnection.connected ? 'text-accent font-medium' : 'text-ink-muted'
                      }`}
                    >
                      {jiraConnection.connected
                        ? `Connected · ${jiraConnection.siteName || 'Jira Cloud'}`
                        : 'Not connected'}
                    </p>
                  </div>
                </div>
              </div>

              <p className="text-[13px] text-ink-secondary leading-relaxed">
                {jiraConnection.connected && jiraConnection.projectKey
                  ? `Creating issues in ${jiraConnection.projectKey}${
                      jiraConnection.projectName ? ` (${jiraConnection.projectName})` : ''
                    }.`
                  : 'Create Jira issues directly from compiled daily updates.'}
              </p>

              {banners.jira && (
                <p className="px-3 py-2 rounded-[6px] bg-accent-bg border border-accent-border text-[12.5px] text-accent">
                  {banners.jira}
                </p>
              )}

              {configJira && jiraConnection.connected && (
                <div className="pt-2 border-t border-line-subtle space-y-2.5">
                  {jiraConnection.sites.length > 1 && (
                    <div className="space-y-1">
                      <label
                        htmlFor="jira-site-select"
                        className="block text-[12px] font-medium text-ink-secondary"
                      >
                        Jira site
                      </label>
                      <select
                        id="jira-site-select"
                        value={jiraConnection.cloudId || ''}
                        onChange={(e) => {
                          const site = jiraConnection.sites.find((s) => s.id === e.target.value);
                          if (site) {
                            selectJiraTarget({
                              cloudId: site.id,
                              siteName: site.name,
                              siteUrl: site.url,
                              projectKey: '',
                              projectName: '',
                            });
                          }
                        }}
                        className="w-full h-9 px-2.5 rounded-[6px] bg-canvas border border-line text-[12.5px] text-ink"
                      >
                        {jiraConnection.sites.map((site) => (
                          <option key={site.id} value={site.id}>
                            {site.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  <div className="space-y-1">
                    <label
                      htmlFor="jira-project-select"
                      className="flex items-center gap-1.5 text-[12px] font-medium text-ink-secondary"
                    >
                      <FolderKanban className="w-3.5 h-3.5 text-accent" aria-hidden="true" />
                      <span>Target project</span>
                    </label>
                    {loadingJiraProjects ? (
                      <p className="text-[12.5px] text-ink-muted">Loading projects…</p>
                    ) : jiraProjects.length > 0 ? (
                      <select
                        id="jira-project-select"
                        value={jiraConnection.projectKey || ''}
                        onChange={(e) => {
                          const proj = jiraProjects.find((p) => p.key === e.target.value);
                          if (proj) {
                            selectJiraTarget({ projectKey: proj.key, projectName: proj.name });
                          }
                        }}
                        className="w-full h-9 px-2.5 rounded-[6px] bg-canvas border border-line text-[12.5px] text-ink"
                      >
                        <option value="" disabled>
                          Select a Jira project…
                        </option>
                        {jiraProjects.map((proj) => (
                          <option key={proj.key} value={proj.key}>
                            {proj.key} — {proj.name}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <p className="text-[12px] text-ink-muted">
                        No accessible projects found on this site.
                      </p>
                    )}
                  </div>
                </div>
              )}
            </div>

            <div className="flex items-center gap-2 pt-2 border-t border-line-subtle">
              {jiraConnection.connected ? (
                <>
                  <button
                    type="button"
                    onClick={() => setConfigJira((v) => !v)}
                    className="h-8 px-3 rounded-[6px] border border-line bg-surface hover:bg-surface-2 text-[12.5px] font-medium text-ink cursor-pointer"
                  >
                    {configJira ? 'Done' : 'Change project'}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDisconnectAndRefresh(disconnectJira)}
                    className="ml-auto inline-flex items-center gap-1 h-8 px-2.5 rounded-[6px] text-[12px] font-medium text-ink-muted hover:text-danger hover:bg-danger-bg cursor-pointer"
                  >
                    <Unlink className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Disconnect</span>
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => handleConnectIntegration('Jira Cloud', false, startJiraOAuth)}
                  className={`inline-flex items-center gap-1.5 h-8 px-3.5 rounded-[6px] text-[12.5px] font-semibold transition-colors cursor-pointer ${
                    isAtFreeIntegrationLimit
                      ? 'border border-line bg-surface hover:bg-surface-2 text-ink'
                      : 'bg-cta-bg hover:bg-accent-hover text-cta-fg'
                  }`}
                >
                  {isAtFreeIntegrationLimit && <Lock className="w-3 h-3 text-ink-muted" aria-hidden="true" />}
                  <span>{isAtFreeIntegrationLimit ? 'Unlock with Pro' : 'Connect'}</span>
                </button>
              )}
            </div>
          </article>

          {/* Google Calendar */}
          <article className="rounded-[10px] bg-surface border border-line p-5 flex flex-col justify-between gap-4">
            <div className="space-y-3">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <span className="w-9 h-9 rounded-[8px] bg-surface-2 border border-line text-ink flex items-center justify-center shrink-0">
                    <Calendar className="w-4 h-4" aria-hidden="true" />
                  </span>
                  <div className="min-w-0">
                    <h3 className="text-[14px] font-semibold text-ink">Google Calendar</h3>
                    <p
                      className={`text-[12px] ${
                        googleCalendarConnection.connected
                          ? 'text-accent font-medium'
                          : 'text-ink-muted'
                      }`}
                    >
                      {googleCalendarConnection.connected
                        ? `Connected${
                            googleCalendarConnection.email
                              ? ` · ${googleCalendarConnection.email}`
                              : ''
                          }`
                        : 'Not connected'}
                    </p>
                  </div>
                </div>
              </div>

              <p className="text-[13px] text-ink-secondary leading-relaxed">
                Push reminders and extracted next steps directly onto your primary calendar.
              </p>

              {banners.gcal && (
                <p className="px-3 py-2 rounded-[6px] bg-accent-bg border border-accent-border text-[12.5px] text-accent">
                  {banners.gcal}
                </p>
              )}
            </div>

            <div className="flex items-center gap-2 pt-2 border-t border-line-subtle">
              {googleCalendarConnection.connected ? (
                <button
                  type="button"
                  onClick={() => void handleDisconnectAndRefresh(disconnectGoogleCalendar)}
                  className="ml-auto inline-flex items-center gap-1 h-8 px-2.5 rounded-[6px] text-[12px] font-medium text-ink-muted hover:text-danger hover:bg-danger-bg cursor-pointer"
                >
                  <Unlink className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Disconnect</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() =>
                    handleConnectIntegration('Google Calendar', false, startGoogleCalendarOAuth)
                  }
                  className={`inline-flex items-center gap-1.5 h-8 px-3.5 rounded-[6px] text-[12.5px] font-semibold transition-colors cursor-pointer ${
                    isAtFreeIntegrationLimit
                      ? 'border border-line bg-surface hover:bg-surface-2 text-ink'
                      : 'bg-cta-bg hover:bg-accent-hover text-cta-fg'
                  }`}
                >
                  {isAtFreeIntegrationLimit && <Lock className="w-3 h-3 text-ink-muted" aria-hidden="true" />}
                  <span>{isAtFreeIntegrationLimit ? 'Unlock with Pro' : 'Connect'}</span>
                </button>
              )}
            </div>
          </article>
        </div>
      </section>

      {/* Bottom Data Portability Row */}
      <section className="rounded-[10px] bg-surface border border-line p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-[14px] font-semibold text-ink">Data portability</h2>
          <p className="text-[13px] text-ink-muted mt-0.5">
            Download your{' '}
            <span className="sekh-tabular text-ink">{logs.length}</span>{' '}
            {logs.length === 1 ? 'entry' : 'entries'} anytime in open Markdown or JSON format.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleExportPdf}
            disabled={logs.length === 0}
            className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-[8px] bg-cta-bg hover:bg-accent-hover text-cta-fg text-[13px] font-semibold transition-colors cursor-pointer disabled:opacity-40"
          >
            {canUseExport('pdf') ? (
              <Download className="w-3.5 h-3.5" aria-hidden="true" />
            ) : (
              <Lock className="w-3.5 h-3.5" aria-hidden="true" />
            )}
            <span>PDF</span>
          </button>
          <button
            type="button"
            onClick={handleExportWord}
            disabled={logs.length === 0}
            className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-[8px] border border-line bg-surface hover:bg-surface-2 text-[13px] font-medium text-ink transition-colors cursor-pointer disabled:opacity-40"
          >
            {canUseExport('word') ? (
              <Download className="w-3.5 h-3.5 text-ink-muted" aria-hidden="true" />
            ) : (
              <Lock className="w-3.5 h-3.5 text-ink-muted" aria-hidden="true" />
            )}
            <span>Word (.doc)</span>
          </button>
          <button
            type="button"
            onClick={handleExportMarkdown}
            disabled={logs.length === 0}
            className="inline-flex items-center gap-1.5 h-9 px-3.5 rounded-[8px] border border-line bg-surface hover:bg-surface-2 text-[13px] font-medium text-ink transition-colors cursor-pointer disabled:opacity-40"
          >
            <Download className="w-3.5 h-3.5 text-ink-muted" aria-hidden="true" />
            <span>Markdown</span>
          </button>
          <button
            type="button"
            onClick={handleExportJson}
            disabled={logs.length === 0}
            className="inline-flex items-center gap-1.5 h-9 px-3 rounded-[8px] border border-line bg-surface hover:bg-surface-2 text-[12.5px] font-medium text-ink-muted hover:text-ink transition-colors cursor-pointer disabled:opacity-40"
          >
            <span>JSON backup</span>
          </button>
        </div>
      </section>

      {exportNotice && (
        <div
          role="status"
          className="px-4 py-2.5 rounded-[8px] bg-accent-bg border border-accent-border text-[13px] text-accent font-medium"
        >
          {exportNotice}
        </div>
      )}

      {/* Self-Serve Account Deletion (NDPA 2023 / GDPR / Google API Compliance) */}
      {isAuthenticated && user && (
        <section className="rounded-[10px] bg-surface border border-line p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h2 className="text-[14px] font-semibold text-ink">Delete account</h2>
            <p className="text-[13px] text-ink-muted mt-0.5">
              Permanently erase your cloud journal, reminders, connected tokens, and account profile.
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              setDeleteConfirmText('');
              setDeleteError(null);
              setDeleteDialogOpen(true);
            }}
            className="inline-flex items-center justify-center gap-1.5 h-9 px-3.5 rounded-[8px] border border-line bg-surface hover:bg-danger-bg hover:text-danger hover:border-danger/30 text-[13px] font-medium text-ink-secondary transition-colors cursor-pointer shrink-0"
          >
            <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Delete account</span>
          </button>
        </section>
      )}

      <ModalDialog
        isOpen={deleteDialogOpen}
        onClose={() => {
          if (!deletingAccount) setDeleteDialogOpen(false);
        }}
        title="Delete your SEKH account?"
        description="This permanently deletes your cloud Work Journal, Reminders, OAuth connections, and subscription records. Export a Markdown or JSON backup first if you want a copy."
        maxWidthClass="max-w-md"
      >
        <div className="space-y-4">
          <div className="space-y-1.5">
            <label
              htmlFor="delete-account-confirm"
              className="block text-[12.5px] font-medium text-ink-secondary"
            >
              Type <strong className="font-semibold text-ink">DELETE</strong> to confirm
            </label>
            <input
              id="delete-account-confirm"
              type="text"
              value={deleteConfirmText}
              onChange={(e) => setDeleteConfirmText(e.target.value)}
              placeholder="DELETE"
              autoComplete="off"
              className="w-full h-10 px-3 rounded-[8px] bg-canvas border border-line focus:border-danger text-[14px] text-ink placeholder:text-ink-muted/60"
            />
          </div>

          {deleteError && (
            <InlineNotice
              tone="error"
              message={deleteError}
              onDismiss={() => setDeleteError(null)}
              autoDismissMs={0}
            />
          )}

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              autoFocus
              disabled={deletingAccount}
              onClick={() => setDeleteDialogOpen(false)}
              className="h-9 px-4 rounded-[8px] border border-line bg-surface hover:bg-surface-2 text-[13px] font-medium text-ink transition-colors cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={deletingAccount || deleteConfirmText.trim() !== 'DELETE'}
              onClick={handleDeleteAccount}
              className="inline-flex items-center justify-center gap-1.5 h-9 px-4 rounded-[8px] bg-danger text-white text-[13px] font-semibold transition-opacity disabled:opacity-40 cursor-pointer"
            >
              {deletingAccount && <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />}
              <span>Permanently delete</span>
            </button>
          </div>
        </div>
      </ModalDialog>

      <footer className="pt-4 border-t border-line-subtle flex flex-wrap items-center justify-between gap-3 text-[12px] text-ink-muted">
        <div className="flex items-center gap-4">
          <Link to="/privacy" className="hover:text-ink underline transition-colors">
            Privacy Policy
          </Link>
          <Link to="/terms" className="hover:text-ink underline transition-colors">
            Terms of Service
          </Link>
        </div>
        <a href="mailto:usesekh.app@gmail.com" className="hover:text-ink transition-colors">
          usesekh.app@gmail.com
        </a>
      </footer>
    </div>
  );
}
