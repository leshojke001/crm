import type { ComponentType } from 'react';
import { createRootRoute, createRoute, createRouter, Link, Outlet } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';
import type { Feature, PermissionCode } from '@crm/shared';
import { AppShell } from '@/components/layout/AppShell';
import { Alert } from '@/components/ui/misc';
import { useSession } from '@/lib/session';
import { AcceptInvitePage } from '@/pages/auth/AcceptInvitePage';
import { LoginPage } from '@/pages/auth/LoginPage';
import { ForgotPasswordPage, ResetPasswordPage } from '@/pages/auth/PasswordPages';
import { RegisterPage } from '@/pages/auth/RegisterPage';
import { VerifyEmailPage } from '@/pages/auth/VerifyEmailPage';
import { AuditPage } from '@/pages/AuditPage';
import { DashboardPage } from '@/pages/DashboardPage';
import { OnboardingPage } from '@/pages/OnboardingPage';
import { RolesPage } from '@/pages/RolesPage';
import { StructurePage } from '@/pages/StructurePage';
import { ClientsPage } from '@/pages/clients/ClientsPage';
import { CrmSettingsPage } from '@/pages/clients/CrmSettingsPage';
import { ImportPage } from '@/pages/clients/ImportPage';
import { CompanyPage, ContactPage } from '@/pages/clients/RecordPages';
import { DealPage } from '@/pages/deals/DealPage';
import { DealsPage } from '@/pages/deals/DealsPage';
import { PipelinesPage } from '@/pages/deals/PipelinesPage';
import { TasksPage } from '@/pages/tasks/TasksPage';
import { CallsPage } from '@/pages/telephony/CallsPage';
import { AutomationPage } from '@/pages/automation/AutomationPage';
import { AccountingPage } from '@/pages/accounting/AccountingPage';
import { AnalyticsPage } from '@/pages/analytics/AnalyticsPage';
import { BillingPage } from '@/pages/billing/BillingPage';
import { InvoiceDocument } from '@/pages/billing/InvoiceDocument';
import { PlatformInvoice, PlatformPage } from '@/pages/platform/PlatformPage';
import { CatalogSettingsPage } from '@/pages/catalog/CatalogSettingsPage';
import { ProductPage } from '@/pages/catalog/ProductPage';
import { ProductsPage } from '@/pages/catalog/ProductsPage';
import { PriceListPage } from '@/pages/pricing/PriceListPage';
import { ContractsPage } from '@/pages/contracts/ContractsPage';
import { StatementPage } from '@/pages/receivables/StatementPage';
import { PriceListsPage } from '@/pages/pricing/PriceListsPage';
import { InventoryPage } from '@/pages/inventory/InventoryPage';
import { InvoiceForm } from '@/pages/invoices/InvoiceForm';
import { InvoicePage } from '@/pages/invoices/InvoicePage';
import { InvoicesPage } from '@/pages/invoices/InvoicesPage';
import { OrderForm } from '@/pages/orders/OrderForm';
import { OrderPage } from '@/pages/orders/OrderPage';
import { OrdersPage } from '@/pages/orders/OrdersPage';
import { StockDocumentForm } from '@/pages/inventory/StockDocumentForm';
import { StockDocumentPage } from '@/pages/inventory/StockDocumentPage';
import { OrganizationSettingsPage } from '@/pages/settings/OrganizationSettingsPage';
import { ProfilePage } from '@/pages/settings/ProfilePage';
import { IntegrationsPage } from '@/pages/integrations/IntegrationsPage';
import { TeamPage } from '@/pages/team/TeamPage';

/** Renders the page only if the member has the permission (the API enforces it as well). */
/** The page needs the permission (or any of the listed ones). */
function guarded(permission: PermissionCode | PermissionCode[], Page: ComponentType, feature?: Feature) {
  return function Guarded() {
    const { can, hasFeature } = useSession();
    const { t } = useTranslation();
    if (feature && !hasFeature(feature)) return <Alert tone="warning">{t('errors.feature_not_in_plan')}</Alert>;
    return [permission].flat().some((p) => can(p)) ? <Page /> : <Alert tone="warning">{t('errors.permission_denied')}</Alert>;
  };
}

function NotFound() {
  const { t } = useTranslation();
  return (
    <div className="flex min-h-full flex-col items-center justify-center gap-3 p-8 text-center">
      <div className="text-5xl font-bold text-slate-300">404</div>
      <p className="text-slate-600">{t('errors.not_found')}</p>
      <Link to="/" className="font-medium text-brand-600 hover:underline">{t('nav.dashboard')}</Link>
    </div>
  );
}

const root = createRootRoute({ component: Outlet, notFoundComponent: NotFound });
const app = createRoute({ getParentRoute: () => root, id: 'app', component: AppShell });

const routes = [
  createRoute({ getParentRoute: () => root, path: '/login', component: LoginPage }),
  createRoute({ getParentRoute: () => root, path: '/register', component: RegisterPage }),
  createRoute({ getParentRoute: () => root, path: '/forgot-password', component: ForgotPasswordPage }),
  createRoute({ getParentRoute: () => root, path: '/reset-password', component: ResetPasswordPage }),
  createRoute({ getParentRoute: () => root, path: '/verify-email', component: VerifyEmailPage }),
  createRoute({ getParentRoute: () => root, path: '/invite', component: AcceptInvitePage }),
  createRoute({ getParentRoute: () => root, path: '/onboarding', component: OnboardingPage }),
  app.addChildren([
    createRoute({ getParentRoute: () => app, path: '/', component: DashboardPage }),
    createRoute({ getParentRoute: () => app, path: '/clients', component: guarded('crm.client.read', ClientsPage) }),
    createRoute({ getParentRoute: () => app, path: '/clients/import', component: guarded('crm.client.import', ImportPage) }),
    createRoute({ getParentRoute: () => app, path: '/clients/settings', component: guarded('crm.settings.manage', CrmSettingsPage) }),
    createRoute({ getParentRoute: () => app, path: '/clients/companies/$id', component: guarded('crm.client.read', CompanyPage) }),
    createRoute({ getParentRoute: () => app, path: '/clients/companies/$id/statement', component: guarded('finance.invoice.read', StatementPage) }),
    createRoute({ getParentRoute: () => app, path: '/clients/contracts', component: guarded('crm.client.read', ContractsPage) }),
    createRoute({ getParentRoute: () => app, path: '/clients/contacts/$id', component: guarded('crm.client.read', ContactPage) }),
    createRoute({ getParentRoute: () => app, path: '/deals', component: guarded('crm.deal.read', DealsPage) }),
    createRoute({ getParentRoute: () => app, path: '/deals/pipelines', component: guarded('crm.pipeline.manage', PipelinesPage) }),
    createRoute({ getParentRoute: () => app, path: '/deals/$id', component: guarded('crm.deal.read', DealPage) }),
    createRoute({ getParentRoute: () => app, path: '/tasks', component: guarded('task.task.read', TasksPage) }),
    createRoute({ getParentRoute: () => app, path: '/tasks/automation', component: guarded('automation.rule.manage', AutomationPage) }),
    createRoute({ getParentRoute: () => app, path: '/accounting', component: guarded('accounting.journal.read', AccountingPage) }),
    createRoute({ getParentRoute: () => app, path: '/analytics', component: guarded('sales.order.read', AnalyticsPage, 'analytics') }),
    createRoute({ getParentRoute: () => app, path: '/billing', component: guarded('org.settings.read', BillingPage) }),
    createRoute({ getParentRoute: () => app, path: '/billing/invoices/$id', component: guarded('org.settings.read', InvoiceDocument) }),
    createRoute({ getParentRoute: () => app, path: '/platform', component: PlatformPage }),
    createRoute({ getParentRoute: () => app, path: '/platform/invoices/$id', component: PlatformInvoice }),
    createRoute({ getParentRoute: () => app, path: '/calls', component: guarded('crm.client.read', CallsPage) }),
    createRoute({ getParentRoute: () => app, path: '/orders', component: guarded('sales.order.read', OrdersPage) }),
    createRoute({ getParentRoute: () => app, path: '/orders/new', component: guarded('sales.order.manage', OrderForm) }),
    createRoute({ getParentRoute: () => app, path: '/orders/$id', component: guarded('sales.order.read', OrderPage) }),
    createRoute({ getParentRoute: () => app, path: '/orders/$id/edit', component: guarded('sales.order.manage', OrderForm) }),
    createRoute({ getParentRoute: () => app, path: '/invoices', component: guarded('finance.invoice.read', InvoicesPage) }),
    createRoute({ getParentRoute: () => app, path: '/invoices/new', component: guarded('finance.invoice.manage', InvoiceForm) }),
    createRoute({ getParentRoute: () => app, path: '/invoices/$id', component: guarded('finance.invoice.read', InvoicePage) }),
    createRoute({ getParentRoute: () => app, path: '/invoices/$id/edit', component: guarded('finance.invoice.manage', InvoiceForm) }),
    createRoute({ getParentRoute: () => app, path: '/products', component: guarded('catalog.product.read', ProductsPage) }),
    createRoute({ getParentRoute: () => app, path: '/products/settings', component: guarded('catalog.product.manage', CatalogSettingsPage) }),
    createRoute({ getParentRoute: () => app, path: '/products/price-lists', component: guarded('catalog.product.read', PriceListsPage) }),
    createRoute({ getParentRoute: () => app, path: '/products/price-lists/$id', component: guarded('catalog.product.read', PriceListPage) }),
    createRoute({ getParentRoute: () => app, path: '/products/$id', component: guarded('catalog.product.read', ProductPage) }),
    createRoute({ getParentRoute: () => app, path: '/inventory', component: guarded('inventory.stock.read', InventoryPage) }),
    createRoute({ getParentRoute: () => app, path: '/inventory/new', component: guarded('inventory.document.post', StockDocumentForm) }),
    createRoute({ getParentRoute: () => app, path: '/inventory/documents/$id', component: guarded('inventory.stock.read', StockDocumentPage) }),
    createRoute({ getParentRoute: () => app, path: '/team', component: guarded('team.member.read', TeamPage) }),
    createRoute({ getParentRoute: () => app, path: '/structure', component: guarded('org.settings.read', StructurePage) }),
    createRoute({ getParentRoute: () => app, path: '/roles', component: guarded('team.role.read', RolesPage) }),
    createRoute({ getParentRoute: () => app, path: '/audit', component: guarded('audit.log.read', AuditPage) }),
    createRoute({ getParentRoute: () => app, path: '/integrations', component: guarded(['integration.shop.manage', 'finance.provider.manage', 'integration.carrier.manage', 'integration.telephony.manage', 'integration.webhook.manage'], IntegrationsPage) }),
    createRoute({ getParentRoute: () => app, path: '/settings', component: guarded('org.settings.read', OrganizationSettingsPage) }),
    createRoute({ getParentRoute: () => app, path: '/profile', component: ProfilePage }),
  ]),
];

export const router = createRouter({ routeTree: root.addChildren(routes), defaultPreload: false });

declare module '@tanstack/react-router' {
  interface Register { router: typeof router }
}
