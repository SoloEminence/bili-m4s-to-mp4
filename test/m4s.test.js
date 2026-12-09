import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, writeFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { convertM4s, stripPadding, trackKind, NotM4s } from '../lib/m4s.js';

const fixture = (name) => new URL(`./fixtures/${name}`, import.meta.url);
const videoBytes = readFileSync(fixture('dash-video.m4s'));
const audioBytes = readFileSync(fixture('dash-audio.m4s'));
const video = new Blob([videoBytes]);
const audio = new Blob([audioBytes]);
// Bilibili's PC client prefixes its cache files with nine ASCII zeros.
const padded = (bytes) => new Blob([new TextEncoder().encode('000000000'), bytes]);
const fourcc = async (blob, at) => String.fromCharCode(...new Uint8Array(await blob.slice(at, at + 4).arrayBuffer()));

test('strips PC-client padding before the ftyp box', async () => {
  const { blob, padding } = await stripPadding(padded(videoBytes));
  assert.equal(padding, 9);
  assert.equal(blob.size, video.size);
  assert.equal(await fourcc(blob, 4), 'ftyp');
});

test('detects video and audio tracks', async () => {
  assert.equal(await trackKind(video), 'video');
  assert.equal(await trackKind(audio), 'audio');
});

test('merges in either order, with or without padding', async () => {
  const a = await convertM4s([padded(audioBytes), padded(videoBytes)]);
  const b = await convertM4s([video, audio]);
  assert.equal(a.kind, 'merged');
  assert.equal(a.paddingRemoved, 18);
  assert.equal(a.blob.size, b.blob.size);
  assert.equal(await fourcc(a.blob, 4), 'ftyp');
});

test('rejects two tracks of the same kind and FLV caches', async () => {
  await assert.rejects(convertM4s([video, video]), /Both files are video/);
  await assert.rejects(stripPadding(new Blob([new TextEncoder().encode('FLV\x01\x05')])), NotM4s);
});

test('CLI merges a cache folder into merged.mp4', () => {
  const dir = mkdtempSync(join(tmpdir(), 'm4s-'));
  writeFileSync(join(dir, '30080.m4s'), Buffer.concat([Buffer.from('000000000'), videoBytes]));
  writeFileSync(join(dir, '30280.m4s'), Buffer.concat([Buffer.from('000000000'), audioBytes]));
  const out = execFileSync(process.execPath, [fileURLToPath(new URL('../cli.js', import.meta.url)), dir]).toString();
  assert.match(out, /merged, removed 18 padding bytes/);
  // The two per-track headers become one, so only check it holds both payloads' worth.
  assert.ok(statSync(join(dir, 'merged.mp4')).size > Math.max(videoBytes.length, audioBytes.length));
});
