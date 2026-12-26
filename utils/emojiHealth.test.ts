import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { bundledSullyStickerUrl, cachedEmojiOriginal, emojiCacheName, loadEmojiOriginal } from './emojiOriginals';
import { checkEmoji, scanEmojiLibrary } from './emojiHealth';
import { prepareEmojiExport } from './emojiExport';
import { DB } from './db';
import JSZip from 'jszip';
import { legacyStickerLinks, portableEmojiRow } from './emojiBackup';
import { reportOfflineStickerResult, saveOfflineStickers } from './emojiOffline';
import * as analytics from './analytics';
import { getBlobForRef } from './blobRef';

const url = 'https://example.test/cat.gif';
const bytes = 'GIF89a-animated-original';
let entries: Map<string, Response>;
let displayable: (source: string) => boolean;
const network = vi.fn<typeof fetch>();

beforeEach(() => {
    entries = new Map();
    displayable = source => source.startsWith('blob:');
    vi.stubGlobal('caches', { has: async () => true, open: async () => ({
        match: async (key: string) => entries.get(key)?.clone(),
        put: async (key: string, response: Response) => { entries.set(key, response); },
    }) });
    vi.stubGlobal('fetch', network.mockReset());
    vi.stubGlobal('Image', class {
        onload?: () => void;
        onerror?: () => void;
        set src(value: string) { queueMicrotask(() => displayable(value) ? this.onload?.() : this.onerror?.()); }
        removeAttribute() {}
    });
});
afterEach(() => vi.unstubAllGlobals());

it('loads the private bundled preset before contacting any CDN', async () => {
    const preset = 'https://cdn.jsdelivr.net/gh/qegj567-cloud/SullyOS-assets@main/bgm/SULLY/see.png';
    vi.stubEnv('VITE_PRIVATE_BUNDLED_STICKERS', '1');
    try {
        network.mockResolvedValueOnce(new Response(bytes, { headers: { 'Content-Type': 'image/png' } }));
        expect((await loadEmojiOriginal(preset)).blob).toBeDefined();
        expect(network.mock.calls[0][0]).toBe(bundledSullyStickerUrl(preset));
        expect(network).toHaveBeenCalledTimes(1);
        expect(bundledSullyStickerUrl('https://other.test/see.png', true)).toBeUndefined();
    } finally { vi.unstubAllEnvs(); }
});

it('saves fetched originals permanently, without deleting failed links or changing group', async () => {
    const good = { name: 'offline-good', url, categoryId: 'old-group' };
    const bad = { name: 'offline-bad', url: 'https://example.test/bad.png', categoryId: 'old-group' };
    await DB.saveEmoji(good.name, good.url, good.categoryId);
    await DB.saveEmoji(bad.name, bad.url, bad.categoryId);
    network.mockImplementation(async input => String(input) === url ? new Response(bytes, { headers: { 'Content-Type': 'image/gif' } }) : new Response(null, { status: 404 }));
    const progress = vi.fn();
    const result = await saveOfflineStickers([good, bad], new AbortController().signal, progress);
    expect(result).toEqual({ saved: 1, failed: 1, skipped: 0, total: 2 });
    const rows = await DB.getEmojis();
    const saved = rows.find(row => row.name === good.name)!;
    expect(saved).toMatchObject({ categoryId: good.categoryId, offlineSourceUrl: url });
    expect(await (await getBlobForRef(saved.url))!.text()).toBe(bytes);
    expect(rows.find(row => row.name === bad.name)).toEqual(bad);
    expect(portableEmojiRow('emojis', saved, legacyStickerLinks([saved])).url).toBe(saved.url);
    const track = vi.spyOn(analytics, 'trackEvent').mockImplementation(() => {});
    reportOfflineStickerResult(result, false);
    expect(track).toHaveBeenCalledWith('保存表情原图到本机', { 结果: '部分完成' });
    expect(track).toHaveBeenCalledTimes(1);
    track.mockRestore();
    await DB.deleteScannedEmojis([saved, bad]);
});

it('exports real cached remote bytes with source identity only in offline mode', async () => {
    network.mockResolvedValue(new Response(bytes, { headers: { 'Content-Type': 'image/gif' } }));
    const row = { name: 'remote', url };
    const pack = await prepareEmojiExport([row], '离线', [], new AbortController().signal, true);
    const zip = await JSZip.loadAsync(await pack.blob.arrayBuffer());
    const { items } = JSON.parse(await zip.file('sully-stickers.json')!.async('string'));
    expect(items[0]).toMatchObject({ sourceUrl: url, name: row.name });
    expect(await zip.file(items[0].path)!.async('string')).toEqual(bytes);
    const bad = 'https://example.test/failed.png';
    network.mockResolvedValueOnce(new Response(null, { status: 404 }));
    await expect(prepareEmojiExport([{ name: '不可读', url: bad }], '离线', [], new AbortController().signal, true)).rejects.toThrow('离线包未生成');
});

it('shares an in-flight fetch and persists original bytes for offline display, scanning and export', async () => {
    network.mockResolvedValueOnce(new Response(bytes, { headers: { 'Content-Type': 'image/gif' } }));
    const [a, b] = await Promise.all([loadEmojiOriginal(url), loadEmojiOriginal(url)]);
    expect(a.blob).toBe(b.blob);
    expect(await (await cachedEmojiOriginal(url))!.text()).toBe(bytes);
    network.mockRejectedValue(new Error('offline'));
    expect(await checkEmoji(url)).toBe('usable');
    expect(await (await loadEmojiOriginal(url)).blob!.text()).toBe(bytes);
    const zip = await JSZip.loadAsync(await (await prepareEmojiExport([{ name: '猫', url }])).blob.arrayBuffer());
    expect(Object.keys(zip.files)).toEqual(['sully-stickers.json']);
    expect(JSON.parse(await zip.file('sully-stickers.json')!.async('string')).items[0].url).toBe(url);
    expect(network).toHaveBeenCalledTimes(1);
    expect(emojiCacheName('u_a')).not.toBe(emojiCacheName('u_b'));
    const token = 'blobref:legacy_cached';
    const legacy = { name: '猫', url: token, backupSourceUrl: url };
    const links = legacyStickerLinks([legacy]);
    expect(portableEmojiRow('emojis', legacy, links).url).toBe(url);
    expect(portableEmojiRow('messages', { type: 'emoji', content: token }, links).content).toBe(url);
    expect(portableEmojiRow('messages', { type: 'text', content: token }, links).content).toBe(token);
    expect(network).toHaveBeenCalledTimes(1);
});

it('separates failed display from display-only links, offline checks and temporary server errors', async () => {
    network.mockRejectedValue(new TypeError('CORS'));
    displayable = source => source === url;
    expect(await checkEmoji(url)).toBe('usable');
    expect(entries.size).toBe(0);
    displayable = () => false;
    expect(await checkEmoji(url)).toBe('unavailable');
    vi.stubGlobal('navigator', { onLine: false });
    expect(await checkEmoji(url)).toBe('unknown');
    vi.stubGlobal('navigator', { onLine: true });
    network.mockResolvedValueOnce(new Response(null, { status: 403 }));
    expect(await checkEmoji(url)).toBe('unavailable');
    for (const status of [408, 429, 503]) {
        network.mockResolvedValueOnce(new Response(null, { status }));
        expect(await checkEmoji(url)).toBe('unknown');
    }
    network.mockResolvedValueOnce(new Response('<html>missing</html>'));
    expect(await checkEmoji(url)).toBe('unavailable');
    expect(entries.size).toBe(0);
    network.mockResolvedValueOnce(new Response(null, { status: 410 }));
    expect(await checkEmoji(url)).toBe('missing');
    vi.stubGlobal('caches', { open: async () => { throw new Error('storage denied'); } });
    network.mockResolvedValueOnce(new Response(null, { status: 404 }));
    expect(await checkEmoji(url)).toBe('unknown');
});

it('checks each unique URL once across categories and never deletes on scan', async () => {
    network.mockResolvedValueOnce(new Response(null, { status: 404 }));
    const first = { name: '坏图', url, categoryId: 'a' };
    const second = { name: '同一外链', url, categoryId: 'b' };
    const local = { name: '丢失的本机文件', url: 'blobref:b_missing', categoryId: 'b' };
    for (const e of [first, second, local]) await DB.saveEmoji(e.name, e.url, e.categoryId);
    const progress = vi.fn();
    const { missing } = await scanEmojiLibrary([first, second, local], new AbortController().signal, progress);
    expect(missing).toHaveLength(3);
    expect(network).toHaveBeenCalledTimes(1);
    expect(progress).toHaveBeenLastCalledWith(3);
    expect(await DB.getEmojis()).toEqual(expect.arrayContaining([first, second, local]));
    // A second tab repaired one item and reassigned another during confirmation.
    await DB.saveEmoji(first.name, 'https://example.test/repaired', first.categoryId);
    await DB.saveEmoji(second.name, second.url, 'new-category');
    expect(await DB.deleteScannedEmojis(missing)).toBe(1);
    expect(await DB.deleteScannedEmojis(missing)).toBe(0);
    expect((await DB.getEmojis()).find(e => e.name === second.name)?.categoryId).toBe('new-category');
});

it('stopping a scan leaves queued sources untouched', async () => {
    let finish!: (response: Response) => void;
    const pending = new Promise<Response>(resolve => { finish = resolve; });
    network.mockReturnValue(pending);
    const controller = new AbortController();
    const items = Array.from({ length: 20 }, (_, index) => ({ name: String(index), url: url + '?' + index }));
    const progress = vi.fn();
    const scanning = scanEmojiLibrary(items, controller.signal, progress);
    await vi.waitFor(() => expect(network).toHaveBeenCalledTimes(4));
    controller.abort();
    finish(new Response(null, { status: 503 }));
    await scanning;
    expect(network).toHaveBeenCalledTimes(4);
    expect(progress).not.toHaveBeenCalled();
});

it('keeps local originals when IndexedDB fails to read their bytes', async () => {
    const read = vi.spyOn(DB, 'getBlobAsset').mockRejectedValue(new Error('database temporarily unavailable'));
    try { expect(await checkEmoji('blobref:b_local')).toBe('unknown'); }
    finally { read.mockRestore(); }
});

it('offers cleanup for a readable local file that the image decoder rejects', async () => {
    const read = vi.spyOn(DB, 'getBlobAsset').mockResolvedValue(new Blob(['broken image']));
    displayable = () => false;
    try { expect(await checkEmoji('blobref:b_broken')).toBe('unavailable'); }
    finally { read.mockRestore(); }
});
