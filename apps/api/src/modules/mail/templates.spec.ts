import { renderMail } from './templates';

describe('renderMail', () => {
  it('renders in Ukrainian and English', () => {
    expect(renderMail({ kind: 'reset_password', name: 'Ann', url: 'https://x/r?t=1' }, 'uk').subject).toBe('Відновлення пароля');
    expect(renderMail({ kind: 'reset_password', name: 'Ann', url: 'https://x/r?t=1' }, 'en').subject).toBe('Password reset');
  });
  it('escapes user-controlled text in HTML', () => {
    const m = renderMail({ kind: 'invitation', organization: '<script>x</script>', inviter: 'A&B', url: 'https://x/i' }, 'en');
    expect(m.html).not.toContain('<script>');
    expect(m.html).toContain('&lt;script&gt;');
    expect(m.text).toContain('https://x/i');
  });
});
