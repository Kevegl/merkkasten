import { createHash } from 'node:crypto';
import { existsSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { extname, join } from 'node:path';

export const MEDIA_TYPES = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.avif': 'image/avif', '.svg': 'image/svg+xml', '.bmp': 'image/bmp',
  '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.oga': 'audio/ogg', '.opus': 'audio/ogg', '.wav': 'audio/wav',
  '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.flac': 'audio/flac', '.mp4': 'video/mp4', '.webm': 'video/webm',
};

export const isMedia = (name) => extname(name).toLowerCase() in MEDIA_TYPES;

// Dateien heissen nach ihrem Inhalt. Gleiche Bilder liegen so nur einmal da.
export const mediaName = (hash, original) => hash.slice(0, 32) + extname(original).toLowerCase();

export function saveMedia(dataDir, buffer, original) {
  const name = mediaName(createHash('sha256').update(buffer).digest('hex'), original);
  const file = join(dataDir, 'media', name);
  if (!existsSync(file)) writeFileSync(file, buffer);
  return name;
}

export function adoptMedia(dataDir, tmpFile, hash, original) {
  const name = mediaName(hash, original);
  const file = join(dataDir, 'media', name);
  if (existsSync(file)) rmSync(tmpFile); else renameSync(tmpFile, file);
  return name;
}
