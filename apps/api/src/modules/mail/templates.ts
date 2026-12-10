import type { Locale } from '@crm/shared';

export type MailTemplate =
  | { kind: 'verify_email'; name: string; url: string }
  | { kind: 'reset_password'; name: string; url: string }
  | { kind: 'invitation'; organization: string; inviter: string; url: string };

interface Rendered { subject: string; text: string; html: string }

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

const copy = {
  uk: {
    verify_email: { subject: 'Підтвердіть електронну пошту', hello: 'Вітаємо', body: 'Щоб підтвердити адресу, перейдіть за посиланням (діє 48 годин):', button: 'Підтвердити пошту' },
    reset_password: { subject: 'Відновлення пароля', hello: 'Вітаємо', body: 'Ви запросили зміну пароля. Посилання діє 1 годину. Якщо це були не ви, просто проігноруйте лист.', button: 'Встановити новий пароль' },
    invitation: { subject: 'Запрошення до організації', body: (o: string, i: string) => `${i} запрошує вас приєднатися до «${o}». Запрошення діє 7 днів.`, button: 'Прийняти запрошення' },
  },
  en: {
    verify_email: { subject: 'Confirm your e-mail', hello: 'Hello', body: 'To confirm your address, open this link (valid for 48 hours):', button: 'Confirm e-mail' },
    reset_password: { subject: 'Password reset', hello: 'Hello', body: 'You asked to reset your password. The link is valid for 1 hour. If it was not you, ignore this e-mail.', button: 'Set a new password' },
    invitation: { subject: 'Invitation to an organization', body: (o: string, i: string) => `${i} invites you to join “${o}”. The invitation is valid for 7 days.`, button: 'Accept invitation' },
  },
} as const;

function layout(paragraphs: string[], button: string, url: string): string {
  return `<!doctype html><html><body style="font-family:Arial,sans-serif;color:#0f172a;max-width:560px;margin:auto;padding:24px">
${paragraphs.map((p) => `<p>${esc(p)}</p>`).join('\n')}
<p><a href="${esc(url)}" style="display:inline-block;background:#4f46e5;color:#fff;padding:10px 18px;border-radius:6px;text-decoration:none">${esc(button)}</a></p>
<p style="color:#64748b;font-size:12px">${esc(url)}</p></body></html>`;
}

export function renderMail(t: MailTemplate, locale: Locale): Rendered {
  const c = copy[locale] ?? copy.uk;
  switch (t.kind) {
    case 'verify_email':
    case 'reset_password': {
      const k = c[t.kind];
      const lines = [`${k.hello}, ${t.name}!`, k.body];
      return { subject: k.subject, text: `${lines.join('\n\n')}\n\n${t.url}\n`, html: layout(lines, k.button, t.url) };
    }
    case 'invitation': {
      const k = c.invitation;
      const line = k.body(t.organization, t.inviter);
      return { subject: `${k.subject}: ${t.organization}`, text: `${line}\n\n${t.url}\n`, html: layout([line], k.button, t.url) };
    }
  }
}
