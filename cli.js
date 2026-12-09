#!/usr/bin/env node
// bili-m4s-to-mp4: join Bilibili cache files (video.m4s + audio.m4s) into one MP4.
// No re-encoding, no ffmpeg, nothing uploaded.
import { openAsBlob, createWriteStream, readdirSync, statSync } from 'node:fs';
import { basename, dirname, join, extname } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { convertM4s } from './lib/m4s.js';

const USAGE = `Usage:
  bili-m4s-to-mp4 <video.m4s> <audio.m4s> [-o out.mp4]
  bili-m4s-to-mp4 <folder containing the two .m4s files> [-o out.mp4]
  bili-m4s-to-mp4 <one.m4s> [-o out.mp4]     (strip PC-client padding only)

Order does not matter; the tool reads which file is video and which is audio.`;

const args = process.argv.slice(2);
const oAt = args.findIndex((a) => a === '-o' || a === '--output');
const output = oAt >= 0 ? args.splice(oAt, 2)[1] : undefined;
if (!args.length || args.includes('-h') || args.includes('--help') || (oAt >= 0 && !output)) {
  console.log(USAGE);
  process.exit(args.length ? 0 : 1);
}

let inputs = args;
if (args.length === 1 && statSync(args[0]).isDirectory()) {
  inputs = readdirSync(args[0]).filter((f) => extname(f).toLowerCase() === '.m4s').map((f) => join(args[0], f));
  if (inputs.length !== 2) {
    console.error(`Expected 2 .m4s files in ${args[0]}, found ${inputs.length}.`);
    process.exit(1);
  }
}

try {
  const blobs = await Promise.all(inputs.map((p) => openAsBlob(p)));
  const result = await convertM4s(blobs);
  const fallback = inputs.length === 1 ? basename(inputs[0], extname(inputs[0])) + (result.kind === 'audio' ? '.m4a' : '.mp4') : 'merged.mp4';
  const target = output ?? join(dirname(inputs[0]), fallback);
  await pipeline(Readable.fromWeb(result.blob.stream()), createWriteStream(target, { flags: 'wx' }));
  const padding = result.paddingRemoved ? `, removed ${result.paddingRemoved} padding bytes` : '';
  console.log(`Saved ${target} (${result.kind}${padding}).`);
} catch (error) {
  console.error(error.code === 'EEXIST' ? `${error.path} already exists; pass -o to pick another name.` : `Error: ${error.message}`);
  process.exit(1);
}
