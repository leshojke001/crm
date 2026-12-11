import { useEffect, useState, type ComponentType } from 'react';
import { Link, Outlet, useNavigate, useRouterState } from '@tanstack/react-router';
import * as DM from '@radix-ui/react-dropdown-menu';
import { useTranslation } from 'react-i18next';
import { BarChart3, BookOpen, CreditCard, Crown, Briefcase, Building2, Check, Plug, CheckSquare, Contact, Network, ChevronsUpDown, History, LayoutDashboard, LogOut, Menu, Package, Phone, Plus, Receipt, ShieldCheck, ShoppingCart, User, Users, Warehouse, X } from 'lucide-react';
import type { Feature, PermissionCode } from '@crm/shared';
import { useSession } from '@/lib/session';
import { cn } from '@/lib/utils';
import { Avatar, Spinner } from '@/components/ui/misc';
import { RemindersBell } from '@/pages/tasks/RemindersBell';
import { IncomingCalls, useTelephony } from '@/pages/telephony/common';
import { LanguageSwitcher } from './LanguageSwitcher';
import { Logo } from './AuthLayout';

interface NavItem { to: string; label: string; icon: ComponentType<{ className?: string }>; permission?: PermissionCode | PermissionCode[]; feature?: Feature; show?: boolean }

/** Main application frame. Only modules that exist and that the user may open are shown. */
export function AppShell() {
  const { t } = useTranslation();
  const { status, me, can, hasFeature } = useSession();
  const navigate = useNavigate();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const href = useRouterState({ select: (s) => s.location.href });
  const [mobileOpen, setMobileOpen] = useState(false);
  const tel = useTelephony();

  useEffect(() => {
    // The shell can still be mounted for a moment after navigating away; only guard app pages.
    if (/^\/(login|register|onboarding)(\/|\?|$)/.test(pathname)) return;
    if (status === 'anonymous') void navigate({ to: '/login', search: href === '/' ? {} : { redirect: href }, replace: true });
    else if (me && !me.current) void navigate({ to: '/onboarding', replace: true });
  }, [status, me, navigate, href, pathname]);
  useEffect(() => setMobileOpen(false), [pathname]);

  if (status !== 'authenticated' || !me?.current) return <Spinner label={t('app.loading')} className="min-h-full" />;

  const items: NavItem[] = ([
    { to: '/', label: t('nav.dashboard'), icon: LayoutDashboard },
    { to: '/clients', label: t('nav.clients'), icon: Contact, permission: 'crm.client.read' },
    { to: '/deals', label: t('nav.deals'), icon: Briefcase, permission: 'crm.deal.read' },
    { to: '/tasks', label: t('nav.tasks'), icon: CheckSquare, permission: 'task.task.read' },
    ...(tel.connected ? [{ to: '/calls', label: t('nav.calls'), icon: Phone, permission: 'crm.client.read' as const }] : []),
    { to: '/orders', label: t('nav.orders'), icon: ShoppingCart, permission: 'sales.order.read' },
    { to: '/invoices', label: t('nav.invoices'), icon: Receipt, permission: 'finance.invoice.read' },
    { to: '/accounting', label: t('nav.accounting'), icon: BookOpen, permission: 'accounting.journal.read' },
    { to: '/analytics', label: t('nav.analytics'), icon: BarChart3, permission: 'sales.order.read', feature: 'analytics' },
    { to: '/products', label: t('nav.products'), icon: Package, permission: 'catalog.product.read' },
    { to: '/inventory', label: t('nav.inventory'), icon: Warehouse, permission: 'inventory.stock.read' },
    { to: '/team', label: t('nav.team'), icon: Users, permission: 'team.member.read' },
    { to: '/structure', label: t('nav.structure'), icon: Network, permission: 'org.settings.read' },
    { to: '/roles', label: t('nav.roles'), icon: ShieldCheck, permission: 'team.role.read' },
    { to: '/audit', label: t('nav.audit'), icon: History, permission: 'audit.log.read' },
    { to: '/integrations', label: t('nav.integrations'), icon: Plug, permission: ['integration.shop.manage', 'finance.provider.manage', 'integration.carrier.manage', 'integration.telephony.manage', 'integration.webhook.manage'] },
    { to: '/settings', label: t('nav.settings'), icon: Building2, permission: 'org.settings.read' },
    { to: '/billing', label: t('nav.billing'), icon: CreditCard, permission: 'org.settings.read' },
    { to: '/platform', label: t('nav.platform'), icon: Crown, show: me.user.platformAdmin },
  ] as NavItem[]).filter((i) => (i.show ?? true) && (!i.feature || hasFeature(i.feature)) && (!i.permission || [i.permission].flat().some((p) => can(p as PermissionCode))));

  const nav = (
    <nav className="flex flex-1 flex-col gap-1 p-3" aria-label={t('nav.menu')}>
      {items.map(({ to, label, icon: Icon }) => {
        const active = to === '/' ? pathname === '/' : pathname.startsWith(to);
        return (
          <Link key={to} to={to} className={cn('flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors',
            active ? 'bg-white/10 text-white' : 'text-slate-300 hover:bg-white/5 hover:text-white')} aria-current={active ? 'page' : undefined}>
            <Icon className="h-5 w-5 shrink-0" />
            {label}
          </Link>
        );
      })}
    </nav>
  );

  return (
    <div className="flex min-h-full">
      {/* Sidebar: fixed on desktop, drawer on mobile */}
      <aside className="hidden w-64 shrink-0 flex-col bg-slate-900 lg:flex print:hidden">
        <div className="flex h-16 items-center px-5"><Logo className="text-white" /></div>
        <OrgSwitcher />
        {nav}
      </aside>
      {mobileOpen && (
        <div className="fixed inset-0 z-40 lg:hidden">
          <div className="absolute inset-0 bg-slate-900/50" onClick={() => setMobileOpen(false)} />
          <aside className="absolute inset-y-0 left-0 flex w-72 flex-col bg-slate-900 shadow-xl">
            <div className="flex h-16 items-center justify-between px-5">
              <Logo className="text-white" />
              <button className="rounded-md p-1 text-slate-300 hover:text-white" onClick={() => setMobileOpen(false)} aria-label={t('common.close')}><X className="h-6 w-6" /></button>
            </div>
            <OrgSwitcher />
            {nav}
          </aside>
        </div>
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex h-16 print:hidden items-center gap-3 border-b border-slate-200 bg-white/90 px-4 backdrop-blur sm:px-6">
          <button className="rounded-md p-2 text-slate-600 hover:bg-slate-100 lg:hidden" onClick={() => setMobileOpen(true)} aria-label={t('nav.menu')}>
            <Menu className="h-5 w-5" />
          </button>
          <div className="min-w-0 flex-1 truncate text-sm font-medium text-slate-700 lg:hidden">{me.current.organization.name}</div>
          <div className="ml-auto flex items-center gap-3">
            <RemindersBell />
            <LanguageSwitcher />
            <UserMenu />
          </div>
        </header>
        <BillingBanner />
        <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-6 sm:px-6 lg:px-8 print:max-w-none print:p-0">
          <Outlet />
        </main>
        <IncomingCalls />
      </div>
    </div>
  );
}

function OrgSwitcher() {
  const { t } = useTranslation();
  const { me, switchOrganization } = useSession();
  const navigate = useNavigate();
  if (!me?.current) return null;
  const current = me.current.organization;
  return (
    <div className="px-3 pb-2">
      <DM.Root>
        <DM.Trigger className="flex w-full items-center gap-3 rounded-lg bg-white/5 px-3 py-2.5 text-left text-white hover:bg-white/10">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-brand-600 text-sm font-semibold">{current.name[0]?.toUpperCase()}</span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-medium">{current.name}</span>
            <span className="block truncate text-xs text-slate-400">{t(`org.status_${current.status}`)}</span>
          </span>
          <ChevronsUpDown className="h-4 w-4 text-slate-400" aria-label={t('nav.switchOrg')} />
        </DM.Trigger>
        <DM.Portal>
          <DM.Content align="start" sideOffset={6} className="z-50 w-64 rounded-xl border border-slate-200 bg-white p-1 shadow-lg">
            <DM.Label className="px-3 py-1.5 text-xs font-medium text-slate-500">{t('nav.switchOrg')}</DM.Label>
            {me.organizations.map((o) => (
              <DM.Item key={o.id} onSelect={() => { if (o.id !== current.id) void switchOrganization(o.id).then(() => navigate({ to: '/' })); }}
                className="flex cursor-pointer items-center gap-2 rounded-lg px-3 py-2 text-sm text-slate-700 outline-none data-[highlighted]:bg-slate-100">
                <span className="min-w-0 flex-1 truncate">{o.name}</span>
                {o.id === current.id && <Check className="h-4 w-4 text-brand-600" />}
              </DM.Item>
            ))}
            <DM.Separator className="my-1 h-px bg-slate-100" />
            <DM.Item onSelect={() => void navigate({ to: '/onboarding', search: { new: true } })}
              className="flex cursor-pointer items-center gap-2 rounded-lg px-3 py-2 text-sm text-slate-700 outline-none data-[highlighted]:bg-slate-100">
              <Plus className="h-4 w-4" /> {t('nav.newOrg')}
            </DM.Item>
          </DM.Content>
        </DM.Portal>
      </DM.Root>
    </div>
  );
}

function UserMenu() {
  const { t } = useTranslation();
  const { me, logout } = useSession();
  const navigate = useNavigate();
  if (!me) return null;
  return (
    <DM.Root>
      <DM.Trigger className="flex items-center gap-2 rounded-full p-0.5 hover:ring-2 hover:ring-slate-200" aria-label={me.user.fullName}>
        <Avatar name={me.user.fullName} className="h-8 w-8" />
      </DM.Trigger>
      <DM.Portal>
        <DM.Content align="end" sideOffset={6} className="z-50 w-60 rounded-xl border border-slate-200 bg-white p-1 shadow-lg">
          <div className="px-3 py-2">
            <div className="truncate text-sm font-medium text-slate-900">{me.user.fullName}</div>
            <div className="truncate text-xs text-slate-500">{me.user.email}</div>
          </div>
          <DM.Separator className="my-1 h-px bg-slate-100" />
          <DM.Item onSelect={() => void navigate({ to: '/profile' })} className="flex cursor-pointer items-center gap-2 rounded-lg px-3 py-2 text-sm text-slate-700 outline-none data-[highlighted]:bg-slate-100">
            <User className="h-4 w-4" /> {t('nav.profile')}
          </DM.Item>
          <DM.Item onSelect={() => void logout().then(() => navigate({ to: '/login' }))} className="flex cursor-pointer items-center gap-2 rounded-lg px-3 py-2 text-sm text-red-600 outline-none data-[highlighted]:bg-red-50">
            <LogOut className="h-4 w-4" /> {t('nav.logout')}
          </DM.Item>
        </DM.Content>
      </DM.Portal>
    </DM.Root>
  );
}

/** Past due: a reminder to pay; suspended: the organization is read-only until it pays. */
function BillingBanner() {
  const { t } = useTranslation();
  const { me, can } = useSession();
  const status = me?.current?.organization.status;
  if (status !== 'past_due' && status !== 'suspended') return null;
  return (
    <div role="alert" className={cn('flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2 text-sm print:hidden sm:px-6', status === 'suspended' ? 'bg-red-600 text-white' : 'bg-amber-100 text-amber-900')}>
      <span>{t(status === 'suspended' ? 'billing.bannerSuspended' : 'billing.bannerPastDue')}</span>
      {can('org.settings.read') && <Link to="/billing" className="font-semibold underline">{t('billing.bannerAction')}</Link>}
    </div>
  );
}
