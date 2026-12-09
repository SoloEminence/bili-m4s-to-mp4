// Turns Bilibili cache files (video.m4s + audio.m4s) into one playable MP4 in the
// browser. The app and PC client store DASH tracks as fragmented MP4; the PC
// client also prepends a few bytes of padding (commonly nine ASCII "0"s) that
// stops players from opening them. Nothing here uploads anything.
import { mergeAudioVideo, MergeUnsupported } from './mp4-merge.js';
export { MergeUnsupported };
export class NotM4s extends Error {
    constructor(message, reason) {
        super(message);
        this.reason = reason;
    }
}
const SCAN_BYTES = 64;
// Returns the file without any bytes before its ftyp box, so players can read it.
export async function stripPadding(file) {
    const head = new Uint8Array(await file.slice(0, SCAN_BYTES).arrayBuffer());
    if (head[0] === 0x46 && head[1] === 0x4c && head[2] === 0x56) {
        throw new NotM4s('This is an FLV (.blv) file from an older Bilibili version, not an .m4s track.', 'flv');
    }
    for (let at = 4; at + 4 <= head.length; at++) {
        if (head[at] === 0x66 && head[at + 1] === 0x74 && head[at + 2] === 0x79 && head[at + 3] === 0x70) {
            const padding = at - 4;
            return { blob: padding ? file.slice(padding) : file, padding };
        }
    }
    throw new NotM4s('No MP4 header found near the start of the file.', 'unknown');
}
// Reads the handler of the single track in a fragmented MP4 (vide or soun).
export async function trackKind(file) {
    const head = new Uint8Array(await file.slice(0, Math.min(file.size, 1024 * 1024)).arrayBuffer());
    for (let at = 0; at + 12 <= head.length; at++) {
        if (head[at] === 0x68 && head[at + 1] === 0x64 && head[at + 2] === 0x6c && head[at + 3] === 0x72) {
            const handler = String.fromCharCode(head[at + 12], head[at + 13], head[at + 14], head[at + 15]);
            if (handler === 'vide')
                return 'video';
            if (handler === 'soun')
                return 'audio';
        }
    }
    return null;
}
// One file: strip padding and return it as a playable track.
// Two files: strip both, work out which is video, and merge without re-encoding.
export async function convertM4s(files) {
    if (files.length < 1 || files.length > 2)
        throw new Error('Choose one or two .m4s files.');
    const cleaned = await Promise.all(files.map(stripPadding));
    const paddingRemoved = cleaned.reduce((sum, c) => sum + c.padding, 0);
    const kinds = await Promise.all(cleaned.map((c) => trackKind(c.blob)));
    if (cleaned.length === 1) {
        const kind = kinds[0] ?? 'video';
        return { blob: new Blob([cleaned[0].blob], { type: kind === 'audio' ? 'audio/mp4' : 'video/mp4' }), kind, paddingRemoved };
    }
    if (kinds[0] === kinds[1] && kinds[0]) {
        throw new MergeUnsupported(`Both files are ${kinds[0]} tracks. Pick one video.m4s and one audio.m4s from the same folder.`);
    }
    const [video, audio] = kinds[0] === 'audio' || kinds[1] === 'video'
        ? [cleaned[1].blob, cleaned[0].blob]
        : [cleaned[0].blob, cleaned[1].blob];
    return { blob: await mergeAudioVideo(video, audio), kind: 'merged', paddingRemoved };
}
