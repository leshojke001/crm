import { z } from 'zod';
import { uuidSchema } from './schemas';

/**
 * Import of clients from CSV / Excel. The browser reads the file and maps its columns to the
 * fields below; the API receives rows of raw text values and converts and validates them.
 */
export const IMPORT_ENTITIES = ['company', 'contact'] as const;
export type ImportEntity = (typeof IMPORT_ENTITIES)[number];

export const IMPORT_FIELDS = {
  company: ['name', 'legalName', 'taxId', 'kind', 'industry', 'website', 'email', 'phone', 'address', 'description', 'currency', 'paymentTermsDays', 'tags', 'owner'],
  contact: ['fullName', 'lastName', 'firstName', 'middleName', 'email', 'phone', 'position', 'birthday', 'company', 'companyRole', 'description', 'consentMarketing', 'tags', 'owner'],
} as const satisfies Record<ImportEntity, readonly string[]>;
export type ImportField = (typeof IMPORT_FIELDS)[ImportEntity][number];
/** Custom fields are mapped as `cf.<key>`. */
export const CUSTOM_FIELD_PREFIX = 'cf.';

/** Header words (uk / ru / en) used to suggest the mapping of a column; compared in lower case without spaces and punctuation. */
export const IMPORT_HEADER_HINTS: Record<ImportField, string[]> = {
  name: ['назва', 'назвакомпанії', 'компанія', 'название', 'компания', 'name', 'company', 'companyname', 'organization'],
  legalName: ['юридичнаназва', 'повнаназва', 'юридическоеназвание', 'legalname', 'fullname'],
  taxId: ['єдрпоу', 'кодєдрпоу', 'рнокпп', 'іпн', 'інн', 'егрпоу', 'кодегрпоу', 'инн', 'taxid', 'vat', 'vatid', 'edrpou', 'code'],
  kind: ['тип', 'вид', 'type', 'kind'],
  industry: ['галузь', 'отрасль', 'сфера', 'industry'],
  website: ['сайт', 'вебсайт', 'website', 'site', 'url', 'web'],
  email: ['email', 'емейл', 'пошта', 'електроннапошта', 'почта', 'mail', 'e-mail'],
  phone: ['телефон', 'тел', 'мобільний', 'мобильный', 'phone', 'mobile', 'tel'],
  address: ['адреса', 'адрес', 'address'],
  description: ['опис', 'описание', 'примітка', 'примечание', 'коментар', 'комментарий', 'description', 'notes', 'note', 'comment'],
  currency: ['валюта', 'currency'],
  paymentTermsDays: ['відстрочка', 'отсрочка', 'paymentterms', 'terms'],
  tags: ['теги', 'тег', 'мітки', 'метки', 'tags', 'tag', 'labels'],
  owner: ['відповідальний', 'ответственный', 'менеджер', 'owner', 'manager', 'responsible'],
  fullName: ['піб', 'фіо', 'фио', 'імʼятапрізвище', 'контакт', 'контактнаособа', 'контактноелицо', 'fullname', 'contact', 'contactname'],
  lastName: ['прізвище', 'фамилия', 'lastname', 'surname'],
  firstName: ['імʼя', "ім'я", 'імя', 'имя', 'firstname', 'givenname'],
  middleName: ['побатькові', 'отчество', 'middlename', 'patronymic'],
  position: ['посада', 'должность', 'position', 'title', 'jobtitle'],
  birthday: ['датанародження', 'деньнародження', 'датарождения', 'деньрождения', 'birthday', 'birthdate', 'dateofbirth'],
  company: ['компанія', 'компания', 'організація', 'организация', 'company', 'organization', 'account'],
  companyRole: ['рольукомпанії', 'роль', 'role'],
  consentMarketing: ['згоданарозсилку', 'згода', 'согласие', 'subscribed', 'consent', 'marketing'],
};

/** One mapped row: target field → raw cell text. `n` is the row number in the file, for the report. */
export const importRowSchema = z.object({
  n: z.number().int().min(1),
  values: z.record(z.string().max(60), z.string().max(5000).nullable()),
});

const importOptions = {
  entity: z.enum(IMPORT_ENTITIES),
  duplicates: z.enum(['skip', 'update', 'create']).default('skip'),
  tagIds: z.array(uuidSchema).max(10).default([]),
  ownerId: uuidSchema.nullable().optional(),        // default responsible for rows without an "owner" column value
  createCompanies: z.boolean().default(true),        // contacts: create a company that is not found by name / code
};

/** Check of the first rows before importing: nothing is written. */
export const importPreviewSchema = z.object({ ...importOptions, rows: z.array(importRowSchema).min(1).max(500) });

export const createImportSchema = z.object({
  ...importOptions,
  fileName: z.string().trim().min(1).max(255),
  totalRows: z.number().int().min(1).max(50_000),
  mapping: z.record(z.string().max(200), z.string().max(60)).optional(),   // column header → field, kept for the history
});
export const importBatchSchema = z.object({ rows: z.array(importRowSchema).min(1).max(500) });
