#!/usr/bin/env node
// Synthetic test images, generated rather than committed as binary
// fixtures: keeps the repo text-only and makes the exact/near-duplicate
// relationships between files explicit and easy to reason about (a real
// photo's "is this the same moment" relationship to another real photo
// isn't something a reader can verify by looking at the code).

import sharp from 'sharp';
import { mkdirSync } from 'node:fs';

export const FIXTURES_DIR = '/tmp/photo-mcp-fixtures';

export async function generateFixtures() {
  mkdirSync(FIXTURES_DIR, { recursive: true });

  const red = { create: { width: 800, height: 600, channels: 3, background: { r: 200, g: 30, b: 30 } } };
  const blue = { create: { width: 800, height: 600, channels: 3, background: { r: 20, g: 40, b: 210 } } };

  // Exact duplicate pair: byte-identical, should be caught by sha256.
  await sharp(red).jpeg({ quality: 90 }).toFile(`${FIXTURES_DIR}/IMG_0001.jpg`);
  const { copyFileSync } = await import('node:fs');
  copyFileSync(`${FIXTURES_DIR}/IMG_0001.jpg`, `${FIXTURES_DIR}/IMG_0001_copy.jpg`);

  // Near duplicate: same visual content, different size/compression, so
  // sha256 differs but phash should land within the similarity threshold.
  await sharp(red).resize(400, 300).jpeg({ quality: 70 }).toFile(`${FIXTURES_DIR}/IMG_0001_resized.jpg`);

  // Visually distinct, should not group with the above at all.
  await sharp(blue).jpeg({ quality: 90 }).toFile(`${FIXTURES_DIR}/IMG_0002.jpg`);

  // Filename-based screenshot heuristic target; pixel content is irrelevant.
  await sharp(blue).resize(1080, 2400).png().toFile(`${FIXTURES_DIR}/Screenshot_2026-01-01-12-00-00.png`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await generateFixtures();
  console.log(`Fixtures written to ${FIXTURES_DIR}`);
}
