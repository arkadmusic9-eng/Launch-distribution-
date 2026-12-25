import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

// Private R2-compatible local storage root (never mounted via express.static)
export const PRIVATE_STORAGE_ROOT = path.resolve(process.cwd(), 'data', 'r2-storage');
export const CHUNK_TEMP_ROOT = path.resolve(process.cwd(), 'data', 'r2-chunks');

fs.mkdirSync(PRIVATE_STORAGE_ROOT, { recursive: true });
fs.mkdirSync(CHUNK_TEMP_ROOT, { recursive: true });

export const isR2Configured = Boolean(
  process.env.R2_ACCOUNT_ID?.trim() &&
  process.env.R2_ACCESS_KEY_ID?.trim() &&
  process.env.R2_SECRET_ACCESS_KEY?.trim() &&
  process.env.R2_BUCKET_NAME?.trim()
);

const ALLOWED_EXTENSIONS = new Set([
  '.wav', '.flac', '.mp3', '.m4a', '.aiff', '.ogg',
  '.jpg', '.jpeg', '.png', '.webp',
  '.pdf', '.txt', '.csv', '.zip',
]);

export function validateFileExtension(filename: string): boolean {
  const ext = path.extname(filename || '').toLowerCase();
  return ALLOWED_EXTENSIONS.has(ext);
}

export function resolveSafeStoragePath(storageKey: string): string {
  const safeKey = storageKey.replace(/^\/+/, '');
  const resolved = path.resolve(PRIVATE_STORAGE_ROOT, safeKey);
  if (!resolved.startsWith(PRIVATE_STORAGE_ROOT + path.sep)) {
    throw new Error('Invalid storage path.');
  }
  return resolved;
}

export function resolveSafeChunkDir(uploadId: string): string {
  const clean = uploadId.replace(/[^a-zA-Z0-9_-]/g, '');
  const resolved = path.resolve(CHUNK_TEMP_ROOT, clean);
  if (!resolved.startsWith(CHUNK_TEMP_ROOT + path.sep)) {
    throw new Error('Invalid chunk directory.');
  }
  return resolved;
}

export function writePrivateFile(storageKey: string, data: Buffer): { sha256: string; size: number } {
  const target = resolveSafeStoragePath(storageKey);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, data);
  const sha256 = crypto.createHash('sha256').update(data).digest('hex');
  return { sha256, size: data.length };
}

export function readPrivateFile(storageKey: string): Buffer | null {
  const target = resolveSafeStoragePath(storageKey);
  if (!fs.existsSync(target)) return null;
  return fs.readFileSync(target);
}

export function getStorageStats(): { fileCount: number; totalBytes: number; mode: string } {
  let fileCount = 0;
  let totalBytes = 0;
  function walk(dir: string) {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) {
        fileCount += 1;
        totalBytes += fs.statSync(full).size;
      }
    }
  }
  walk(PRIVATE_STORAGE_ROOT);
  return {
    fileCount,
    totalBytes,
    mode: isR2Configured ? 'Cloudflare R2 Configured' : 'Private Local R2-Compatible Vault',
  };
}
