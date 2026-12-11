import { strToU8, zipSync } from 'fflate';

/** Files of the OpenCart extension (integrations/opencart/andq), bundled as text and loaded on demand. */
const FILES = import.meta.glob('../../../../../integrations/opencart/andq/**/*', { query: '?raw', import: 'default' }) as Record<string, () => Promise<string>>;
const ROOT = '/integrations/opencart/andq/';

/** Paths inside the archive, as OpenCart's installer expects them (install.json at the top). */
export const moduleFiles = () => Object.keys(FILES).map((k) => k.slice(k.indexOf(ROOT) + ROOT.length)).sort();

/** Builds andq.ocmod.zip in the browser and saves it. */
export async function downloadOpenCartModule() {
  const entries = await Promise.all(Object.entries(FILES).map(async ([k, load]) => [k.slice(k.indexOf(ROOT) + ROOT.length), strToU8(await load())] as const));
  const zip = zipSync(Object.fromEntries(entries));
  const url = URL.createObjectURL(new Blob([zip as BlobPart], { type: 'application/zip' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = 'andq.ocmod.zip';
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
