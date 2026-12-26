import { spaceDatabaseName } from './userSpaces';

// Per-space, disposable copies. Keep original URLs in the library and in old messages.
export const emojiCacheName = (spaceId?: string) => spaceDatabaseName('sully-emoji-originals-v1', spaceId);
export function hasEmojiCacheStorage(): boolean {
    try { return !!globalThis.caches; } catch { return false; }
}
export async function clearEmojiOriginals(spaceId: string) {
    if (hasEmojiCacheStorage()) await caches.delete(emojiCacheName(spaceId));
}
export const isRemoteEmoji = (url: string) => /^https?:\/\//i.test(url);

// Only the eight exact upstream presets have a private APK copy. Keep their
// original URLs as record identities, including in old messages and backups.
export function bundledSullyStickerUrl(url: string, enabled = import.meta.env.VITE_PRIVATE_BUNDLED_STICKERS === '1') {
    if (!enabled) return undefined;
    const match = /^https:\/\/cdn\.jsdelivr\.net\/gh\/qegj567-cloud\/SullyOS-assets@main\/bgm\/SULLY\/(see|fight|w|night|an|sDN|wait|sorry)\.png$/.exec(url);
    return match ? `${import.meta.env.BASE_URL}sully/private-stickers/${match[1]}.png` : undefined;
}

/** Older backups may have materialized a cached link as a local blob. */
export function stickerLink(row: { url: string; backupSourceUrl?: string }): string | undefined {
    if (isRemoteEmoji(row.url)) return row.url;
    if (row.backupSourceUrl && isRemoteEmoji(row.backupSourceUrl)) return row.backupSourceUrl;
}

export async function cachedEmojiOriginal(url: string): Promise<Blob | undefined> {
    if (!isRemoteEmoji(url) || typeof caches === 'undefined') return;
    const cache = await caches.open(emojiCacheName());
    const response = await cache.match(url);
    if (response) {
        const blob = await response.blob();
        if (blob.size) return blob;
    }
}

const timeoutMs = 12000;
/** Only a definite load error counts as a failed display. Slow/offline clients can retry. */
export function probeEmojiImage(src: string): Promise<'ok' | 'error' | 'timeout'> {
    return new Promise(resolve => {
        const img = new Image();
        const finish = (result: 'ok' | 'error' | 'timeout') => {
            clearTimeout(timer);
            img.onload = img.onerror = null;
            img.removeAttribute('src');
            resolve(result);
        };
        const timer = setTimeout(() => finish('timeout'), timeoutMs);
        img.onload = () => finish('ok');
        img.onerror = () => finish('error');
        img.src = src;
    });
}

export async function probeEmojiBlob(blob: Blob) {
    const url = URL.createObjectURL(blob);
    try { return await probeEmojiImage(url); }
    finally { URL.revokeObjectURL(url); }
}

// Verify that an actual image was delivered before persisting it (some hosts return HTML with HTTP 200).
export async function rememberEmojiOriginal(url: string, blob: Blob): Promise<boolean> {
    if (!blob.size || await probeEmojiBlob(blob) !== 'ok') return false;
    try {
        const cache = await caches.open(emojiCacheName());
        await cache.put(url, new Response(blob));
    } catch (error) { console.warn('[Emoji] original cache write failed', { error }); }
    return true;
}

type Original = { blob?: Blob; failure?: 'missing' | 'retry' };
const pending = new Map<string, Promise<Original>>();

async function resolveOriginal(url: string, retry: boolean): Promise<Original> {
    const bundled = bundledSullyStickerUrl(url);
    if (bundled) {
        try {
            const response = await fetch(bundled, { __sullyHandlesFailure: true } as RequestInit);
            if (!response.ok) throw new Error(`Bundled sticker HTTP ${response.status}`);
            const blob = await response.blob();
            if (await rememberEmojiOriginal(url, blob)) return { blob };
            throw new Error('Bundled sticker could not be decoded');
        } catch (error) {
            console.warn('[Emoji] bundled sticker read failed', { error });
            // A damaged or incomplete package must not prevent the normal fallback.
        }
    }
    let cacheReadable = true;
    try {
        const blob = await cachedEmojiOriginal(url);
        if (blob) return { blob };
    } catch (error) { cacheReadable = false; console.warn('[Emoji] original cache read failed', { error }); }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        // A cross-origin byte read can fail while the same URL still displays in an img.
        const response = await fetch(url, { signal: controller.signal, cache: retry ? 'reload' : 'default', __sullyHandlesFailure: true } as RequestInit);
        if (!response.ok) {
            console.warn('[Emoji] original request failed', { status: response.status });
            if (!cacheReadable || response.status === 408 || response.status === 429 || response.status >= 500) return { failure: 'retry' };
            if (response.status === 404 || response.status === 410) return { failure: 'missing' };
            return {};
        }
        const blob = await response.blob();
        if (await rememberEmojiOriginal(url, blob)) return { blob };
        console.warn('[Emoji] original response is not a decodable image');
    } catch (error) { console.warn('[Emoji] original byte read failed', { kind: error instanceof Error ? error.name : 'unknown' }); /* A separate display probe can still succeed when a host refuses CORS. */ }
    finally { clearTimeout(timer); }
    return !cacheReadable || controller.signal.aborted ? { failure: 'retry' } : {};
}

export function loadEmojiOriginal(url: string, retry = false): Promise<Original> {
    const key = (retry ? 'retry:' : '') + url;
    const existing = pending.get(key);
    if (existing) return existing;
    const request = resolveOriginal(url, retry).finally(() => pending.delete(key));
    pending.set(key, request);
    return request;
}
