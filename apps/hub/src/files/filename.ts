import { basename } from 'node:path';
import { FILE_LIMITS } from '@agent-hq/shared';

/** Keep only a safe display name: no directories, control chars or reserved characters. */
export function sanitizeFileName(raw: string | undefined | null): string {
  const base = basename(String(raw ?? '').replace(/\\/g, '/'));
  // eslint-disable-next-line no-control-regex
  let name = base.replace(/[\u0000-\u001f\u007f<>:"/\\|?*]+/g, '_').replace(/^\.+/, '').trim();
  if (!name) name = 'file';
  if (name.length > FILE_LIMITS.nameMaxChars) {
    const dot = name.lastIndexOf('.');
    const ext = dot > 0 && name.length - dot <= 16 ? name.slice(dot) : '';
    name = name.slice(0, FILE_LIMITS.nameMaxChars - ext.length) + ext;
  }
  return name;
}

/** RFC 6266 attachment header with an ASCII fallback and a UTF-8 filename*. */
export function contentDisposition(name: string): string {
  const ascii = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  const encoded = encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}
