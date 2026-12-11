import type { BillingInvoiceStatus, BillingPeriod, Feature, PlatformSettings, PermissionCode, Scope, SubscriptionStatus } from '@crm/shared';

export interface Organization {
  id: string;
  slug: string;
  name: string;
  status: 'trial' | 'active' | 'past_due' | 'suspended' | 'closed';
  baseCurrency: string;
  defaultLocale: string;
  timezone: string;
  countryCode: string | null;
  createdAt: string;
  isOwner?: boolean;
}

export interface Me {
  user: { id: string; email: string; fullName: string; phone: string | null; locale: string; emailVerified: boolean; createdAt: string; platformAdmin: boolean };
  organizations: Organization[];
  current: { organization: Organization; memberId: string; isOwner: boolean; permissions: PermissionCode[]; scopes: Partial<Record<PermissionCode, Scope>>; features: Feature[] } | null;
}

export interface RoleRef { id: string; name: string; systemKey: 'admin' | 'employee' | null }

export interface Member {
  id: string;
  userId: string;
  status: 'invited' | 'active' | 'disabled';
  isOwner: boolean;
  position: string | null;
  branchId: string | null;
  departmentId: string | null;
  joinedAt: string | null;
  fullName: string;
  email: string;
  phone: string | null;
  roles: RoleRef[];
}

export interface Role extends RoleRef {
  description: string | null;
  permissions: PermissionCode[];
  scopes: Partial<Record<PermissionCode, Scope>>;
  memberCount: number;
  createdAt: string;
}

export interface Invitation {
  id: string;
  email: string;
  roleIds: string[];
  position: string | null;
  expiresAt: string;
  createdAt: string;
}

export interface AuditItem {
  id: string;
  occurredAt: string;
  action: string;
  entityType: string | null;
  entityId: string | null;
  changes: Record<string, unknown> | null;
  ip: string | null;
  actorId: string | null;
  actorName: string | null;
  actorEmail: string | null;
}

export interface LegalEntity {
  id: string;
  kind: 'company' | 'fop';
  name: string;
  shortName: string | null;
  taxId: string | null;
  vatPayer: boolean;
  vatNumber: string | null;
  countryCode: string;
  currency: string;
  legalAddress: string | null;
  iban: string | null;
  bankName: string | null;
  directorName: string | null;
  isDefault: boolean;
}

export interface Branch {
  id: string;
  name: string;
  code: string | null;
  legalEntityId: string | null;
  isMain: boolean;
  timezone: string | null;
  address: string | null;
  phone: string | null;
  memberCount: number;
}

export interface Department {
  id: string;
  name: string;
  branchId: string | null;
  parentId: string | null;
  headMemberId: string | null;
  memberCount: number;
}

export interface TagRef { id: string; name: string; color: string }
export interface Tag extends TagRef { usage: number; createdAt: string }

export interface CustomField {
  id: string;
  entityType: 'company' | 'contact';
  key: string;
  label: string;
  dataType: 'text' | 'number' | 'date' | 'bool' | 'select' | 'url';
  options: string[] | null;
  isRequired: boolean;
  sortOrder: number;
}

export interface Page<T> { items: T[]; total: number; page: number; limit: number }

export interface CompanyRow {
  id: string; name: string; legalName: string | null; taxId: string | null; isCustomer: boolean; isSupplier: boolean;
  email: string | null; phone: string | null; ownerId: string | null; ownerName: string | null; contactCount: number;
  tags: TagRef[]; createdAt: string; updatedAt: string;
}

export interface Company {
  id: string; name: string; legalName: string | null; taxId: string | null; vatNumber: string | null; isCustomer: boolean; isSupplier: boolean;
  industry: string | null; website: string | null; email: string | null; phone: string | null; address: string | null;
  description: string | null; currency: string | null; paymentTermsDays: number;
  priceListId: string | null; priceList?: { id: string; name: string } | null; defaultDiscountPct: number;
  creditLimit: number | null; isBlocked: boolean; blockReason: string | null; blockOnOverdue: boolean; ownerId: string | null; ownerName: string | null;
  branchId: string | null; branch: { id: string; name: string } | null; createdByName: string | null;
  customFields: Record<string, unknown>; tags: TagRef[]; createdAt: string; updatedAt: string;
  contacts: { contactId: string; firstName: string | null; lastName: string | null; middleName: string | null; email: string | null; phone: string | null; position: string | null; role: string | null; isPrimary: boolean }[];
  canEdit: boolean; canDelete: boolean;
}

export interface ContactRow {
  id: string; firstName: string | null; lastName: string | null; middleName: string | null; email: string | null; phone: string | null;
  position: string | null; ownerId: string | null; ownerName: string | null; tags: TagRef[];
  companies: { id: string; name: string; role: string | null; isPrimary: boolean }[]; createdAt: string; updatedAt: string;
}

export interface Contact extends ContactRow {
  birthday: string | null; description: string | null; consentMarketing: boolean; consentAt: string | null;
  customFields: Record<string, unknown>; createdByName: string | null; canEdit: boolean; canDelete: boolean;
}

export interface TimelineEntry {
  type: 'note' | 'activity'; id: string; at: string; authorName: string | null; canEdit: boolean; canDelete: boolean;
  body: string | null; isPinned?: boolean; kind?: string; direction?: 'in' | 'out' | null; subject?: string | null; durationMin?: number | null;
  meta?: { callId?: string; status?: string } | null;
}
export interface Timeline { pinned: TimelineEntry[]; items: TimelineEntry[]; nextBefore: string | null }

export type StageKind = 'open' | 'won' | 'lost';
export interface Stage { id: string; name: string; kind: StageKind; probability: number | null; color: string; sortOrder: number; dealCount: number }
export interface Pipeline { id: string; name: string; currency: string | null; isDefault: boolean; stages: Stage[] }

export interface DealRow {
  id: string; title: string; pipelineId: string; stageId: string; status: StageKind; amount: number | null; currency: string;
  expectedCloseDate: string | null; closedAt: string | null; companyId: string | null; companyName: string | null;
  contactId: string | null; contactName: string | null; ownerId: string | null; ownerName: string | null;
  stage: { id: string; name: string; kind: StageKind; color: string } | null; tags: TagRef[]; stageChangedAt: string; createdAt: string; updatedAt: string;
}
export interface Deal extends DealRow {
  source: string | null; description: string | null; lostReason: string | null; createdByName: string | null;
  history: { at: string; from: string | null; to: string | null; by: string | null }[]; canEdit: boolean; canDelete: boolean;
}
export interface Board {
  pipeline: { id: string; name: string; currency: string | null };
  stages: { id: string; name: string; kind: StageKind; color: string; probability: number | null; count: number; sums: { currency: string; amount: number }[]; deals: DealRow[] }[];
}

export interface Task {
  id: string; title: string; description: string | null; status: 'open' | 'done' | 'canceled'; priority: number;
  dueAt: string | null; remindAt: string | null; completedAt: string | null; overdue: boolean;
  assigneeId: string | null; assigneeName: string | null; createdBy: string | null; createdByName: string | null;
  company: { id: string; name: string | null } | null; contact: { id: string; name: string | null } | null; deal: { id: string; title: string | null } | null;
  canEdit: boolean; canDelete: boolean; createdAt: string;
}
export interface Reminders { reminders: Task[]; overdue: number; today: number }

export interface Unit { id: string; code: string; name: string; isFractional: boolean; sortOrder: number; usage: number }
export interface Category { id: string; name: string; parentId: string | null; sortOrder: number; productCount: number }
export type Tracking = 'none' | 'lot' | 'serial';
export interface VariantRow {
  id: string; name: string | null; sku: string; barcode: string | null; price: number; currency: string; isActive: boolean;
  costPrice?: number | null; onHand: number; reserved: number; low: boolean;
}
export interface ProductRow {
  id: string; kind: 'goods' | 'service'; name: string; brand: string | null; description: string | null; vatRate: number | null; uktzed: string | null; tracking: Tracking;
  shelfLifeDays: number | null; isActive: boolean; createdAt: string; updatedAt: string; category: { id: string; name: string } | null;
  unit: { id: string; code: string; name: string; isFractional: boolean } | null; variants: VariantRow[]; low: boolean; onHand?: number;
}
export interface Product extends ProductRow { currency: string | null; hasMovements: boolean; createdByName: string | null; canSeeCost: boolean }
export interface Warehouse {
  id: string; name: string; code: string | null; branchId: string | null; branchName: string | null; address: string | null;
  isDefault: boolean; isActive: boolean; allowNegativeStock: boolean; positions: number;
}
export interface ProductStock {
  levels: { warehouseId: string; variantId: string; onHand: number; reserved: number; minQty: number | null; low: boolean }[];
  lots: { id: string; variantId: string; warehouseId: string; lotNumber: string; manufacturedOn: string | null; expiresOn: string | null; onHand: number; unitCost?: number | null }[];
  serials: { id: string; variantId: string; warehouseId: string; serial: string }[];
}
export type StockDocKind = 'receipt' | 'write_off' | 'transfer' | 'count' | 'shipment' | 'return';
export interface StockDocRow {
  id: string; kind: StockDocKind; number: number; status: 'posted' | 'canceled'; docDate: string; createdAt: string;
  warehouse: { id: string; name: string | null }; toWarehouse: { id: string; name: string | null } | null; supplier: { id: string; name: string | null } | null;
  order: { id: string; number: number | null } | null; supplierRef: string | null; comment: string | null; currency: string | null; lineCount: number; totalQty: number; totalCost?: number | null;
  createdByName: string | null; canceledAt: string | null; canceledByName: string | null;
}
export interface StockDoc extends StockDocRow {
  lines: {
    lineNo: number; variantId: string; productId: string; productName: string; variantName: string | null; sku: string; unit: string; qty: number; unitCost?: number | null;
    change: number | null; lots: { lotNumber: string; expiresOn: string | null; qty: number }[]; serials: string[];
  }[];
}
export interface Movement {
  id: string; at: string; qty: number; reason: string; warehouseId: string; warehouseName: string; variantId: string; sku: string; variantName: string | null;
  lotNumber: string | null; serial: string | null; document: { id: string; kind: StockDocKind; number: number } | null; by: string | null; unitCost?: number | null;
}
export type OrderStatus = 'new' | 'confirmed' | 'shipped' | 'completed' | 'canceled';
export interface OrderRow {
  id: string; number: number; status: OrderStatus; currency: string; subtotal: number; discountTotal: number; taxTotal: number; total: number; returnedTotal: number;
  orderedAt: string; deliveryAddress: string | null; comment: string | null; source: 'manual' | 'opencart'; externalNumber: string | null;
  company: { id: string; name: string | null } | null; contact: { id: string; name: string | null } | null; deal: { id: string; title: string | null } | null;
  warehouse: { id: string; name: string | null }; ownerId: string | null; ownerName: string | null; createdByName: string | null; itemCount: number;
  confirmedAt: string | null; shippedAt: string | null; completedAt: string | null; canceledAt: string | null; cancelReason: string | null;
  invoiced: number; paid: number; paymentStatus: 'unpaid' | 'partially_paid' | 'paid';
}
export interface OrderItem {
  id: string; lineNo: number; variantId: string; productId: string; kind: 'goods' | 'service'; tracking: Tracking; name: string; sku: string; unit: string;
  qty: number; unitPrice: number; discountPct: number; vatRate: number | null; discountTotal: number; taxTotal: number; lineTotal: number;
  qtyShipped: number; qtyReturned: number; onHand?: number; reserved?: number;
}
export interface Order extends OrderRow {
  contract: { id: string; number: string; validTo: string | null } | null;
  items: OrderItem[];
  history: { from: string | null; to: OrderStatus; comment: string | null; at: string; by: string | null }[];
  returns: { id: string; number: number; reason: string | null; refundAmount: number; createdAt: string; by: string | null; stockDocumentId: string | null; refunded: number;
    items: { itemId: string; qty: number; restock: boolean; amount: number; serials: string[] }[] }[];
  shipment: { id: string; number: number } | null;
  invoices: { id: string; number: number; status: InvoiceStatus; total: number; amountPaid: number }[];
}
export type InvoiceStatus = 'issued' | 'partially_paid' | 'paid' | 'void';
export interface InvoiceRow {
  id: string; number: number; status: InvoiceStatus; currency: string; subtotal: number; discountTotal: number; taxTotal: number; total: number;
  amountPaid: number; balance: number; issueDate: string; dueDate: string | null; overdue: boolean;
  company: { id: string; name: string | null } | null; contact: { id: string; name: string | null } | null; order: { id: string; number: number | null } | null;
  comment: string | null; voidReason: string | null; voidedAt: string | null; createdAt: string; createdByName: string | null;
}
export interface Invoice extends InvoiceRow {
  contract: { id: string; number: string; signedOn: string | null; validFrom: string } | null;
  items: { id: string; lineNo: number; variantId: string | null; description: string; unit: string; qty: number; unitPrice: number; discountPct: number;
    vatRate: number | null; discountTotal: number; taxTotal: number; lineTotal: number }[];
  payments: { id: string; method: string; amount: number; paidOn: string; reference: string | null; comment: string | null; by: string | null }[];
  seller: { id: string; kind: string; name: string; shortName: string | null; taxId: string | null; vatPayer: boolean; vatNumber: string | null; address: string | null;
    iban: string | null; bankName: string | null; directorName: string | null } | null;
  buyer: { id: string; name: string; taxId: string | null; address: string | null; phone: string | null; email: string | null } | null;
}
export interface PaymentRow {
  id: string; direction: 'in' | 'out'; method: string; amount: number; currency: string; paidOn: string; reference: string | null; comment: string | null;
  invoice: { id: string; number: number | null } | null; return: { id: string; number: number | null; orderId: string | null } | null;
  company: { id: string; name: string | null } | null; by: string | null;
}

export interface Dashboard {
  period: string; from: string; currency: string;
  sales?: {
    orders: number; revenue: number; avgOrder: number; prevOrders: number; prevRevenue: number;
    open: { new: number; confirmed: number; shipped: number };
    bucket: 'day' | 'week' | 'month'; series: { bucket: string; revenue: number; orders: number }[];
    top: { name: string; variantId: string; qty: number; amount: number }[];
  };
  deals?: { open: number; openAmount: number; won: number; wonAmount: number; lost: number; created: number; winRate: number | null };
  clients?: { companies: number; newCompanies: number; prevNewCompanies: number; contacts: number; newContacts: number };
  tasks?: { open: number; overdue: number; done: number };
  finance?: { receivable: number; unpaid: number; overdueAmount: number; overdue: number; received: number; refunded: number };
  inventory?: { products: number; inStock: number; low: number; expiring: number; value?: number };
  team?: { active: number; total: number };
}

export interface PriceListRow {
  id: string; name: string; currency: string; baseDiscountPct: number; validFrom: string | null; validTo: string | null;
  isActive: boolean; comment: string | null; itemCount: number; companyCount: number; updatedAt: string;
}
export interface PriceListItem { variantId: string; productId: string; productName: string; variantName: string | null; sku: string | null; basePrice: number; minQty: number; price: number }
export interface PriceList extends Omit<PriceListRow, 'itemCount'> { items: PriceListItem[] }
export interface LinePrice {
  variantId: string; qty: number; basePrice: number; unitPrice: number; discountPct: number;
  source: 'base' | 'list' | 'adjusted'; minQty: number | null; priceList: { id: string; name: string } | null;
}

export type ContractState = 'in_force' | 'not_started' | 'expired' | 'draft' | 'terminated';
export interface Contract {
  id: string; companyId: string; number: string; title: string | null; status: 'draft' | 'active' | 'terminated'; state: ContractState;
  signedOn: string | null; validFrom: string; validTo: string | null; paymentTermsDays: number | null; creditLimit: number | null;
  priceListId: string | null; priceList: { id: string; name: string } | null; comment: string | null; ownerId: string | null; ownerName: string | null;
  company: { id: string; name: string }; orderCount?: number; invoiceCount?: number;
}
export interface Aging { notDue: number; d1_30: number; d31_60: number; d61_90: number; d90plus: number }
export interface CompanyBalance {
  currency: string; balance: number; overdue: number; aging: Aging; oldestDueDate: string | null; openOrders: number;
  creditLimit: number | null; available: number | null; paymentTermsDays: number; isBlocked: boolean; blockReason: string | null; blockOnOverdue: boolean;
  contract: { id: string; number: string; validTo: string | null } | null;
}
export interface ReceivableRow { company: { id: string; name: string }; balance: number; overdue: number; aging: Aging; oldestDueDate: string | null; creditLimit: number | null; isBlocked: boolean }
export interface Receivables { currency: string; items: ReceivableRow[]; total: number; page: number; limit: number; totals: { debt: number; prepaid: number; overdue: number } }
export interface Statement {
  currency: string; from: string; to: string; opening: number; debit: number; credit: number; closing: number;
  lines: { date: string; kind: 'invoice' | 'payment' | 'refund' | 'return'; id: string; number: number | null; ref: string | null; debit: number; credit: number }[];
  company: { id: string; name: string; taxId: string | null; address: string | null };
  seller: { name: string; taxId: string | null; address: string | null; directorName: string | null } | null;
}

export interface Integration {
  id: string; kind: 'opencart'; name: string; shopUrl: string | null; isActive: boolean; keyPrefix: string;
  warehouse: { id: string; name: string }; priceList: { id: string; name: string | null } | null; member: { id: string; name: string | null };
  lastFeedAt: string | null; lastOrderAt: string | null; lastError: string | null; lastErrorAt: string | null; ordersCount: number; createdAt: string;
  /** only right after creation or key rotation */
  apiKey?: string;
}

export interface Webhook {
  id: string; url: string; description: string | null; events: string[]; isActive: boolean; disabledReason: string | null; failureCount: number;
  lastSuccessAt: string | null; lastFailureAt: string | null; createdAt: string; week: { delivered: number; failed: number; pending: number };
  /** only right after creation or rotation */
  secret?: string;
}

export interface WebhookDelivery {
  id: string; eventId: string; eventType: string; status: 'pending' | 'delivered' | 'failed'; attempts: number; nextAttemptAt: string | null;
  responseStatus: number | null; responseBody: string | null; error: string | null; createdAt: string; deliveredAt: string | null; payload: unknown;
}

export interface OnlinePayment {
  id: string; kind: 'liqpay' | 'monobank'; amount: number; currency: string; status: 'created' | 'processing' | 'success' | 'failure' | 'reversed' | 'expired';
  url: string | null; paymentId: string | null; error: string | null; createdAt: string; updatedAt: string;
}

export interface PaymentProvider {
  kind: 'liqpay' | 'monobank'; isActive: boolean; isTest: boolean; publicKey: string | null; member: { id: string; name: string | null }; updatedAt: string; callbackUrl: string;
}

export type ShipmentStatus = 'created' | 'in_transit' | 'arrived' | 'delivered' | 'returning' | 'returned' | 'canceled';
export interface Place { ref: string; name: string }
export interface Shipment {
  id: string; orderId: string; carrier: CarrierKind; number: string; status: ShipmentStatus; statusText: string | null;
  recipient: { lastName: string; firstName: string; middleName?: string | null; phone: string; city: Place; warehouse: Place & { postomat?: boolean } };
  payer: 'sender' | 'recipient'; weight: number; seats: number; declaredValue: number; codAmount: number | null; deliveryCost: number | null;
  estimatedDelivery: string | null; deliveredAt: string | null; trackedAt: string | null; createdAt: string; trackingUrl: string;
}
export type CarrierKind = 'novaposhta' | 'ukrposhta';
export interface ShippingCarrier {
  kind: CarrierKind; isActive: boolean; ready: boolean; updatedAt: string; senderUuid: string | null;
  sender: { ref: string; name: string; contactRef: string | null; contactName: string | null; phone: string | null } | null;
  city: Place | null; warehouse: Place | null; defaultPayer: 'sender' | 'recipient'; defaultDescription: string | null; defaultWeight: number | null;
}
export interface CarrierAvailable { kind: CarrierKind; defaultPayer: 'sender' | 'recipient'; defaultDescription: string | null; defaultWeight: number | null }

export type TelephonyKind = 'binotel' | 'ringostat';
export interface TelephonyProviderInfo {
  kind: TelephonyKind; isActive: boolean; missedTasks: boolean; projectId: string | null; member: { id: string; name: string }; webhookUrl: string; updatedAt: string;
}
export interface PhoneExtension { memberId: string; name: string; email: string; extension: string | null }
export interface TelephonyAvailable { providers: TelephonyKind[]; extension: string | null }
export type CallStatus = 'ringing' | 'answered' | 'missed' | 'no_answer';
export interface CallRow {
  id: string; provider: TelephonyKind; direction: 'in' | 'out'; status: CallStatus; phone: string; extension: string | null;
  member: { id: string; name: string | null } | null; contact: { id: string; name: string | null } | null; company: { id: string; name: string } | null;
  startedAt: string; waitSec: number | null; talkSec: number | null; hasRecording: boolean; taskId: string | null;
}
export interface AutomationRule {
  id: string; name: string; event: string; isActive: boolean;
  conditions: { pipelineId?: string | null; stageId?: string | null; minAmount?: number | null; shipmentStatus?: string | null };
  title: string; description: string | null; assignee: 'owner' | 'actor' | 'member'; memberId: string | null; dueInHours: number | null; priority: number;
  member: { id: string; name: string | null } | null; runs: number; lastRunAt: string | null; lastError: string | null; lastErrorAt: string | null;
  createdBy: { id: string; name: string | null } | null; createdAt: string; updatedAt: string;
}
export type AccountKind = 'active' | 'passive' | 'active_passive' | 'off_balance';
export interface AccountingEntity { id: string; name: string; taxId: string | null; currency: string; vatPayer: boolean; isDefault: boolean; enabled: boolean }
export interface LedgerAccount { id: string; code: string; name: string; nameEn: string | null; parentId: string | null; kind: AccountKind; isPostable: boolean; isSystem: boolean; isActive: boolean; hasEntries: boolean }
export interface JournalEntry {
  id: string; legalEntityId: string; number: number; date: string; description: string; sourceType: string; sourceId: string | null;
  status: 'posted' | 'reversed'; total: number; reversalOfId: string | null; reversedBy: { id: string; number: number } | null; createdBy: string | null; createdAt: string;
  lines: { id: string; account: { id: string; code: string; name: string }; debit: number; credit: number; company: { id: string; name: string | null } | null; memo: string | null }[];
}
export interface DrCr { debit: number; credit: number }
export interface TrialBalance {
  from: string; to: string;
  rows: { accountId: string; code: string; name: string; kind: AccountKind; isGroup: boolean; level: number; opening: DrCr; turnover: DrCr; closing: DrCr }[];
  totals: { opening: DrCr; turnover: DrCr; closing: DrCr };
}
export interface AccountCard {
  account: { id: string; code: string; name: string; kind: AccountKind }; from: string; to: string; opening: number; closing: number; turnover: DrCr;
  items: { entryId: string; number: number; date: string; description: string; account: string; contra: string[]; debit: number; credit: number; company: { id: string; name: string | null } | null; balance: number }[];
}
export type PostingAccountKey = 'receivable' | 'revenueGoods' | 'revenueServices' | 'vat' | 'cogs' | 'inventory' | 'bank' | 'cash';
export interface PostingSettings {
  isEnabled: boolean; startDate: string; accounts: Record<PostingAccountKey, string>; lastError: string | null; lastErrorAt: string | null; pending: number;
}
export interface VatSettings { vatPayer: boolean; isEnabled: boolean; startDate: string; lastError: string | null; lastErrorAt: string | null }
export interface TaxInvoiceLine { name: string; uktzed: string | null; unit: string; qty: number; price: number; base: number; vatRate: number | null; vat: number }
export interface TaxInvoice {
  id: string; kind: 'tax_invoice' | 'adjustment'; number: number; issueDate: string; firstEvent: 'shipment' | 'payment' | 'return'; status: 'draft' | 'registered' | 'canceled';
  buyer: { companyId: string | null; name: string; vatNumber: string; nonPayer: boolean }; order: { id: string; number: number } | null; invoice: { id: string; number: number } | null;
  returnId: string | null; correctsId: string | null; total: number; baseAmount: number; vatAmount: number; currency: string; lines: TaxInvoiceLine[];
  deadline: string; overdue: boolean; registrationNo: string | null; registeredOn: string | null; cancelReason: string | null; createdBy: string | null; createdAt: string;
  seller?: { name: string; taxId: string | null; vatNumber: string | null; address: string | null }; corrects?: { id: string; number: number; issueDate: string } | null;
}
export interface TaxRegister {
  items: TaxInvoice[];
  summary: { invoices: { count: number; base: number; vat: number }; adjustments: { count: number; base: number; vat: number }; liabilities: number; unregistered: number };
}
export interface SalesTotals { orders: number; qty: number; revenue: number; net: number; cost?: number; margin?: number; marginPct?: number | null }
export interface SalesReport {
  from: string; to: string; currency: string; groupBy: 'period' | 'manager' | 'company' | 'product' | 'category'; bucket?: 'day' | 'week' | 'month'; withCost: boolean;
  totals: SalesTotals; previous: SalesTotals & { from: string; to: string }; rows: (SalesTotals & { key: string | null; label: string | null; share: number })[];
}
export interface TeamKpiRow {
  memberId: string; name: string; active: boolean;
  sales?: { orders: number; revenue: number; margin?: number };
  deals?: { created: number; won: number; wonAmount: number; lost: number; open: number; winRate: number | null };
  tasks?: { done: number; overdue: number; onTimePct: number | null };
  calls?: { outgoing: number; answered: number; missed: number; talkMin: number };
  newClients?: number;
}
export interface TeamReport { from: string; to: string; currency: string; all: boolean; withCost: boolean; rows: TeamKpiRow[] }
export interface ClientRef { key: string; type: 'company' | 'contact'; id: string; name: string }
export interface ClientsReport {
  from: string; to: string; currency: string;
  summary: {
    clients: number; revenue: number; new: number; returning: number; newRevenue: number; lapsed: number;
    abc: Record<'A' | 'B' | 'C', { clients: number; revenue: number }>; segments: Record<string, number>;
  };
  rows: (ClientRef & {
    orders: number; revenue: number; net: number; avgOrder: number; share: number; firstOn: string; lastOn: string; ordersEver: number; daysSinceLast: number;
    abc: 'A' | 'B' | 'C'; rfm: { r: number; f: number; m: number }; segment: string; isNew: boolean;
  })[];
  lapsed: (ClientRef & { lastOn: string; ordersEver: number; revenueEver: number })[];
}
export interface StockReport {
  from: string; to: string; days: number; warehouseId: string | null; withCost: boolean; lowCoverDays: number;
  summary: { inStock: number; units: number; value?: number; out: number; low: number; dead: number; deadValue?: number };
  rows: {
    variantId: string; productId: string; name: string; sku: string; unit: string; category: string | null; onHand: number; reserved: number; minQty: number | null;
    sold: number; perDay: number; coverDays: number | null; turnover: number | null; lastSale: string | null; status: 'out' | 'low' | 'dead' | 'ok'; value?: number;
  }[];
}
export interface FiscalPeriod { month: string; status: 'open' | 'closed'; closedAt: string | null; closedBy: string | null }

// ---------------------------------------------------------------- plans & billing (stage 5)
export interface Plan {
  id: string; code: string; name: string; description: string; currency: string;
  priceMonth: number; priceYear: number | null; features: Feature[]; maxMembers: number | null; trialDays: number;
  isPublic: boolean; isActive: boolean; isDefault: boolean; sort: number; subscribers?: number;
}
export interface Subscription { status: SubscriptionStatus; period: BillingPeriod; paidUntil: string | null; plan: Plan }
export interface BillingInvoice {
  id: string; tenantId: string; kind: 'subscription' | 'topup'; number: string; planId: string | null; planName: string | null;
  period: BillingPeriod | null; periodFrom: string | null; periodTo: string | null;
  amount: number; currency: string; status: BillingInvoiceStatus; issuedOn: string; dueOn: string; paidOn: string | null; note: string | null;
  createdAt: string; organization?: string; seller?: PlatformSettings['seller'];
}
export interface BillingOverview {
  subscription: Subscription | null; plans: Plan[]; features: Feature[];
  usage: { members: number; maxMembers: number | null };
  invoices: BillingInvoice[]; status: Organization['status'];
}
export interface PlatformOrganization {
  id: string; name: string; slug: string; status: Organization['status']; createdAt: string; members: number; ownerEmail: string | null;
  subscription: { planId: string; planName: string; status: SubscriptionStatus; period: BillingPeriod; paidUntil: string | null } | null;
  balance: number;
}
export interface PlatformLogEntry { id: number; at: string; action: string; details: Record<string, unknown>; tenantId: string | null; admin: string | null }
export interface BalanceTx { id: number; kind: 'topup' | 'usage' | 'adjustment'; amount: number; metric: string | null; quantity: number | null; unitPrice: number | null; description: string; ref: string | null; createdAt: string }
export interface Balance { balance: number; overdraftLimit: number; currency: string; minTopup: number; prices: { sms: number | null }; transactions: BalanceTx[] }
