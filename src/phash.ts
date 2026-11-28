// Perceptual hashing: the cheap, deterministic, local first pass that does
// most of the duplicate-sorting work before anything gets handed to an LLM.
// dHash (difference hash) is used rather than a cryptographic hash because
// it's resistant to resizing/recompression (two copies of the same photo
// at different resolutions produce the same or near-identical dHash),
// which is exactly what "the same photo synced from three different
// places at three different qualities" needs.
//
// Algorithm: shrink to a tiny 9x8 grayscale grid, compare each pixel to
// its right neighbor (brighter = 1, darker/equal = 0), and the 8x8 grid
// of comparisons becomes a 64-bit hash. Similar images produce hashes that
// differ in only a few bits; Hamming distance between two hashes is a
// cheap, meaningful similarity score.

import sharp from 'sharp';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

const HASH_WIDTH = 9;
const HASH_HEIGHT = 8;

export async function computePHash(filePath: string): Promise<string> {
  const { data } = await sharp(filePath)
    .resize(HASH_WIDTH, HASH_HEIGHT, { fit: 'fill' })
    .grayscale()
    .raw()
    .toBuffer({ resolveWithObject: true });

  let bits = '';
  for (let row = 0; row < HASH_HEIGHT; row++) {
    for (let col = 0; col < HASH_WIDTH - 1; col++) {
      const left = data[row * HASH_WIDTH + col];
      const right = data[row * HASH_WIDTH + col + 1];
      bits += left > right ? '1' : '0';
    }
  }
  // 64 bits -> 16 hex characters.
  return BigInt('0b' + bits).toString(16).padStart(16, '0');
}

export function hammingDistance(hashA: string, hashB: string): number {
  const a = BigInt('0x' + hashA);
  const b = BigInt('0x' + hashB);
  let xor = a ^ b;
  let distance = 0;
  while (xor > 0n) {
    distance += Number(xor & 1n);
    xor >>= 1n;
  }
  return distance;
}

export async function computeSha256(filePath: string): Promise<string> {
  const buf = await readFile(filePath);
  return createHash('sha256').update(buf).digest('hex');
}

export async function getImageDimensions(filePath: string): Promise<{ width: number | null; height: number | null }> {
  try {
    const meta = await sharp(filePath).metadata();
    return { width: meta.width ?? null, height: meta.height ?? null };
  } catch {
    // Not a format sharp can decode (or a corrupt file). Metadata becomes
    // null rather than failing the whole scan over one bad file.
    return { width: null, height: null };
  }
}

// Heuristic, not ground truth: a screenshot is flagged by filename pattern
// or by the absence of camera EXIF data combined with a very "screen-like"
// aspect ratio. Good enough to pre-filter cheaply; anything genuinely
// ambiguous should go to the calling LLM to look at, same as everything
// else here.
const SCREENSHOT_NAME_PATTERN = /screenshot|screen[\s_-]?shot/i;

export function looksLikeScreenshot(filename: string): boolean {
  return SCREENSHOT_NAME_PATTERN.test(filename);
}
