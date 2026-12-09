// Joins Bilibili's DASH video and audio tracks (fragmented MP4 / .m4s) into one
// fragmented MP4 without decoding or re-encoding. Only the small moov/moof
// boxes are read into memory; mdat payloads are referenced as Blob slices, so
// multi-GB inputs merge almost instantly and without copying media bytes.
//
// Anything outside the narrow, common shape (one track per input, moof+mdat
// pairs, moof-relative data offsets) throws MergeUnsupported so the caller can
// fall back to the FFmpeg engine.
export class MergeUnsupported extends Error {
}
const MAX_BOX_READ = 16 * 1024 * 1024;
const CONTAINERS = new Set(['moov', 'trak', 'mdia', 'minf', 'stbl', 'mvex', 'moof', 'traf', 'edts']);
const fourcc = (bytes, at) => String.fromCharCode(bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]);
const view = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
async function readSlice(blob, start, end) {
    return new Uint8Array(await blob.slice(start, end).arrayBuffer());
}
async function topLevelBoxes(blob) {
    const boxes = [];
    let offset = 0;
    while (offset < blob.size) {
        if (blob.size - offset < 8)
            throw new MergeUnsupported('Truncated box header');
        const head = await readSlice(blob, offset, Math.min(blob.size, offset + 16));
        const dv = view(head);
        let size = dv.getUint32(0);
        let header = 8;
        if (size === 1) {
            if (head.length < 16)
                throw new MergeUnsupported('Truncated large box');
            size = Number(dv.getBigUint64(8));
            header = 16;
        }
        else if (size === 0)
            size = blob.size - offset;
        if (size < header || offset + size > blob.size)
            throw new MergeUnsupported('Invalid box size');
        boxes.push({ type: fourcc(head, 4), start: offset, size, header });
        offset += size;
    }
    return boxes;
}
function children(bytes, from, to) {
    const out = [];
    const dv = view(bytes);
    let offset = from;
    while (offset + 8 <= to) {
        let size = dv.getUint32(offset);
        let header = 8;
        if (size === 1) {
            size = Number(dv.getBigUint64(offset + 8));
            header = 16;
        }
        else if (size === 0)
            size = to - offset;
        if (size < header || offset + size > to)
            throw new MergeUnsupported('Invalid child box');
        out.push({ type: fourcc(bytes, offset + 4), start: offset, size, header });
        offset += size;
    }
    return out;
}
function find(bytes, parent, path) {
    let current = parent ?? { type: '', start: 0, size: bytes.length, header: 0 };
    for (const type of path) {
        if (!current)
            return undefined;
        current = children(bytes, current.start + current.header, current.start + current.size).find(box => box.type === type);
    }
    return current;
}
function findAll(bytes, parent, type) {
    return children(bytes, parent.start + parent.header, parent.start + parent.size).filter(box => box.type === type);
}
function box(type, ...parts) {
    const size = 8 + parts.reduce((sum, part) => sum + part.length, 0);
    const out = new Uint8Array(size);
    const dv = view(out);
    dv.setUint32(0, size);
    for (let i = 0; i < 4; i++)
        out[4 + i] = type.charCodeAt(i);
    let offset = 8;
    for (const part of parts) {
        out.set(part, offset);
        offset += part.length;
    }
    return out;
}
function copyBox(bytes, b) { return bytes.slice(b.start, b.start + b.size); }
// Full-box payload helpers: offsets are relative to the start of the box.
function readMvhd(bytes, b) {
    const dv = view(bytes);
    const p = b.start + b.header;
    const version = bytes[p];
    return version === 1
        ? { timescale: dv.getUint32(p + 20), duration: dv.getBigUint64(p + 24) }
        : { timescale: dv.getUint32(p + 12), duration: BigInt(dv.getUint32(p + 16)) };
}
function readMdhdTimescale(bytes, b) {
    const p = b.start + b.header;
    return view(bytes).getUint32(p + (bytes[p] === 1 ? 20 : 12));
}
function rescale(value, from, to) {
    return from === to ? value : (value * BigInt(to) + BigInt(from) / 2n) / BigInt(from);
}
function setTkhd(trak, trackId, from, to) {
    const trakBox = children(trak, 0, trak.length)[0];
    const tkhd = find(trak, trakBox, ['tkhd']);
    if (!tkhd)
        throw new MergeUnsupported('Missing tkhd');
    const dv = view(trak);
    const p = tkhd.start + tkhd.header;
    if (trak[p] === 1) {
        dv.setUint32(p + 20, trackId);
        dv.setBigUint64(p + 28, rescale(dv.getBigUint64(p + 28), from, to));
    }
    else {
        dv.setUint32(p + 12, trackId);
        dv.setUint32(p + 20, Number(rescale(BigInt(dv.getUint32(p + 20)), from, to)));
    }
    // Edit-list segment durations are expressed in the movie timescale too.
    const elst = find(trak, trakBox, ['edts', 'elst']);
    if (elst && from !== to) {
        const q = elst.start + elst.header;
        const version = trak[q];
        const count = dv.getUint32(q + 4);
        const entry = version === 1 ? 20 : 12;
        for (let i = 0; i < count; i++) {
            const at = q + 8 + i * entry;
            if (version === 1)
                dv.setBigUint64(at, rescale(dv.getBigUint64(at), from, to));
            else
                dv.setUint32(at, Number(rescale(BigInt(dv.getUint32(at)), from, to)));
        }
    }
}
async function readTrack(blob) {
    const boxes = await topLevelBoxes(blob);
    const track = { blob, fragments: [] };
    let moov;
    for (let i = 0; i < boxes.length; i++) {
        const b = boxes[i];
        if (b.type === 'ftyp')
            track.ftyp = await readSlice(blob, b.start, b.start + b.size);
        else if (b.type === 'moov') {
            if (b.size > MAX_BOX_READ)
                throw new MergeUnsupported('moov too large');
            moov = await readSlice(blob, b.start, b.start + b.size);
        }
        else if (b.type === 'moof') {
            const next = boxes[i + 1];
            if (!next || next.type !== 'mdat' || b.size > MAX_BOX_READ)
                throw new MergeUnsupported('moof without mdat');
            const moof = await readSlice(blob, b.start, b.start + b.size);
            const root = children(moof, 0, moof.length)[0];
            const trafs = findAll(moof, root, 'traf');
            if (trafs.length !== 1)
                throw new MergeUnsupported('Expected one traf per moof');
            const tfhd = find(moof, trafs[0], ['tfhd']);
            const tfdt = find(moof, trafs[0], ['tfdt']);
            if (!tfhd || !tfdt)
                throw new MergeUnsupported('Missing tfhd/tfdt');
            const flags = view(moof).getUint32(tfhd.start + tfhd.header) & 0xffffff;
            // An absolute base-data-offset would point into the old file layout.
            if (flags & 0x1)
                throw new MergeUnsupported('Absolute base data offset');
            for (const trun of findAll(moof, trafs[0], 'trun')) {
                if (!(view(moof).getUint32(trun.start + trun.header) & 0x1))
                    throw new MergeUnsupported('trun without data offset');
            }
            const p = tfdt.start + tfdt.header;
            const decodeTime = moof[p] === 1 ? view(moof).getBigUint64(p + 4) : BigInt(view(moof).getUint32(p + 4));
            track.fragments.push({ moof, mdatStart: next.start, mdatSize: next.size, decodeTime, seconds: 0 });
            i++;
        }
        else if (b.type === 'mdat')
            throw new MergeUnsupported('mdat outside a fragment');
    }
    if (!moov || !track.fragments.length)
        throw new MergeUnsupported('Not a fragmented MP4');
    const root = children(moov, 0, moov.length)[0];
    const traks = findAll(moov, root, 'trak');
    const mvhd = find(moov, root, ['mvhd']);
    const trex = find(moov, root, ['mvex', 'trex']);
    if (traks.length !== 1 || !mvhd || !trex)
        throw new MergeUnsupported('Expected a single-track fragmented MP4');
    const mdhd = find(moov, traks[0], ['mdia', 'mdhd']);
    const hdlr = find(moov, traks[0], ['mdia', 'hdlr']);
    if (!mdhd || !hdlr)
        throw new MergeUnsupported('Missing media header');
    const { timescale, duration } = readMvhd(moov, mvhd);
    track.movieTimescale = timescale;
    track.movieDuration = duration;
    track.mediaTimescale = readMdhdTimescale(moov, mdhd);
    track.handler = fourcc(moov, hdlr.start + hdlr.header + 8);
    track.trak = copyBox(moov, traks[0]);
    track.trex = copyBox(moov, trex);
    track.mvhd = copyBox(moov, mvhd);
    if (!track.movieTimescale || !track.mediaTimescale)
        throw new MergeUnsupported('Invalid timescale');
    for (const fragment of track.fragments)
        fragment.seconds = Number(fragment.decodeTime) / track.mediaTimescale;
    // The movie duration may be zero in fragmented files; derive it from the
    // last fragment start when needed (a lower bound good enough for players).
    return track;
}
function u32(value) { const out = new Uint8Array(4); view(out).setUint32(0, value); return out; }
function u64(value) { const out = new Uint8Array(8); view(out).setBigUint64(0, value); return out; }
export async function mergeAudioVideo(videoBlob, audioBlob) {
    const [video, audio] = await Promise.all([readTrack(videoBlob), readTrack(audioBlob)]);
    if (video.handler !== 'vide' || audio.handler !== 'soun')
        throw new MergeUnsupported('Unexpected track types');
    const timescale = video.movieTimescale;
    const audioDuration = rescale(audio.movieDuration, audio.movieTimescale, timescale);
    const duration = video.movieDuration > audioDuration ? video.movieDuration : audioDuration;
    const mvhd = video.mvhd.slice();
    {
        const dv = view(mvhd);
        const version = mvhd[8];
        if (version === 1)
            dv.setBigUint64(8 + 24, duration);
        else
            dv.setUint32(8 + 16, Number(duration));
        dv.setUint32(mvhd.length - 4, 3); // next_track_ID
    }
    const videoTrak = video.trak.slice();
    const audioTrak = audio.trak.slice();
    setTkhd(videoTrak, 1, timescale, timescale);
    setTkhd(audioTrak, 2, audio.movieTimescale, timescale);
    const trex = (source, id) => { const out = source.slice(); view(out).setUint32(12, id); return out; };
    const mehd = box('mehd', new Uint8Array([1, 0, 0, 0]), u64(duration));
    const moov = box('moov', mvhd, videoTrak, audioTrak, box('mvex', mehd, trex(video.trex, 1), trex(audio.trex, 2)));
    const ftyp = video.ftyp ?? box('ftyp', new TextEncoder().encode('iso5'), u32(1), new TextEncoder().encode('iso5iso6mp41'));
    const ordered = [
        ...video.fragments.map(fragment => ({ fragment, id: 1, source: videoBlob })),
        ...audio.fragments.map(fragment => ({ fragment, id: 2, source: audioBlob })),
    ].sort((a, b) => a.fragment.seconds - b.fragment.seconds || a.id - b.id);
    const parts = [ftyp, moov];
    let offset = ftyp.length + moov.length;
    const index = { 1: [], 2: [] };
    ordered.forEach(({ fragment, id, source }, i) => {
        const moof = fragment.moof.slice();
        const root = children(moof, 0, moof.length)[0];
        const mfhd = find(moof, root, ['mfhd']);
        const tfhd = find(moof, root, ['traf', 'tfhd']);
        if (!mfhd || !tfhd)
            throw new MergeUnsupported('Missing mfhd/tfhd');
        view(moof).setUint32(mfhd.start + mfhd.header + 4, i + 1);
        view(moof).setUint32(tfhd.start + tfhd.header + 4, id);
        index[id].push({ time: fragment.decodeTime, offset: BigInt(offset) });
        parts.push(moof, source.slice(fragment.mdatStart, fragment.mdatStart + fragment.mdatSize));
        offset += moof.length + fragment.mdatSize;
    });
    // Movie fragment random access index: lets players seek without scanning.
    const tfra = (id) => {
        const entries = index[id];
        const body = new Uint8Array(16 + entries.length * 19);
        const dv = view(body);
        dv.setUint32(0, 0x01000000); // version 1, flags 0
        dv.setUint32(4, id);
        dv.setUint32(8, 0); // 1-byte traf/trun/sample numbers
        dv.setUint32(12, entries.length);
        entries.forEach((entry, i) => {
            const at = 16 + i * 19;
            dv.setBigUint64(at, entry.time);
            dv.setBigUint64(at + 8, entry.offset);
            body[at + 16] = 1;
            body[at + 17] = 1;
            body[at + 18] = 1;
        });
        return box('tfra', body);
    };
    const tfraVideo = tfra(1);
    const tfraAudio = tfra(2);
    const mfraSize = 8 + tfraVideo.length + tfraAudio.length + 16;
    const mfro = box('mfro', new Uint8Array(4), u32(mfraSize));
    parts.push(box('mfra', tfraVideo, tfraAudio, mfro));
    return new Blob(parts, { type: 'video/mp4' });
}
