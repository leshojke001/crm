import { moduleFiles } from './module';

describe('OpenCart module archive', () => {
  it('contains the installer manifest and every part of the extension', () => {
    const files = moduleFiles();
    expect(files).toContain('install.json');
    expect(files).toEqual(expect.arrayContaining([
      'admin/controller/other/andq.php', 'admin/view/template/other/andq.twig', 'admin/language/en-gb/other/andq.php', 'admin/language/uk-ua/other/andq.php',
      'catalog/controller/event/andq.php', 'catalog/controller/cron/andq.php', 'system/library/client.php', 'system/library/sync.php',
    ]));
    expect(files.every((f) => !f.startsWith('/') && !f.includes('..'))).toBe(true);
  });
});
