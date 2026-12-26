import type { Emoji } from '../types';
import { hashBlob } from '@rei-standard/blob-store';
import { getBlobForRef, isBlobRef, putImageBlobDeduped } from './blobRef';
import { openDB } from './db';
import { isRemoteEmoji, loadEmojiOriginal, probeEmojiBlob, stickerLink } from './emojiOriginals';
import { withSharedAssetLock } from './sharedAssetLock';
import { startStepTrace } from './taskTrace';
import { trackEvent } from './analytics';

/** Read the actual original, never a canvas frame (animated images stay animated). */
export async function readOfflineSticker(row: Emoji, signal: AbortSignal): Promise<Blob> {
    signal.throwIfAborted();
    let blob: Blob | undefined | null;
    if (isBlobRef(row.url)) blob = await getBlobForRef(row.url);
    const link = stickerLink(row);
    if (!blob && link) blob = (await loadEmojiOriginal(link, true)).blob;
    signal.throwIfAborted();
    if (!blob?.size) throw new Error('无法取得表情原图；请检查网络或图床后重试');
    if (typeof Image !== 'undefined' && await probeEmojiBlob(blob) !== 'ok') throw new Error('表情原图无法打开');
    signal.throwIfAborted();
    return blob;
}

/** Preserve group assignment, name and metadata, and never overwrite a row edited meanwhile. */
export async function storeOfflineSticker(row: Emoji, blob: Blob, signal: AbortSignal): Promise<boolean> {
    const source = stickerLink(row);
    if (!source || !isRemoteEmoji(source)) return false;
    const contentHash = await hashBlob(blob);
    return withSharedAssetLock('shared', async () => {
        signal.throwIfAborted();
        const { token } = await putImageBlobDeduped(blob);
        signal.throwIfAborted();
        const db = await openDB();
        return new Promise<boolean>((resolve, reject) => {
            const tx = db.transaction('emojis', 'readwrite');
            const store = tx.objectStore('emojis');
            let saved = false;
            const req = store.get(row.name);
            req.onsuccess = () => {
                const current = req.result as Emoji | undefined;
                if (!current || current.url !== row.url || stickerLink(current) !== source || signal.aborted) return;
                const { backupSourceUrl: _legacy, ...rest } = current;
                store.put({ ...rest, url: token, contentHash, offlineSourceUrl: source });
                saved = true;
            };
            tx.oncomplete = () => resolve(saved);
            tx.onerror = () => reject(tx.error || new Error('Offline sticker write failed'));
            tx.onabort = () => reject(tx.error || new Error('Offline sticker write aborted'));
        });
    });
}

export type OfflineStickerResult = { saved: number; skipped: number; failed: number; total: number };
export function reportOfflineStickerResult(result: OfflineStickerResult, stopped: boolean) {
    trackEvent('保存表情原图到本机', { 结果: stopped ? '停止' : result.saved === result.total ? '完成' : result.saved ? '部分完成' : result.failed ? '失败' : '无变化' });
}
export async function saveOfflineStickers(rows: Emoji[], signal: AbortSignal, onProgress: (result: OfflineStickerResult) => void) {
    const targets = rows.filter(row => stickerLink(row));
    const result: OfflineStickerResult = { saved: 0, skipped: 0, failed: 0, total: targets.length };
    const trace = startStepTrace('stickerOffline');
    trace.step('保存原图', 0, targets.length, '张');
    let next = 0;
    async function worker() {
        while (!signal.aborted && next < targets.length) {
            const row = targets[next++];
            try {
                const blob = await readOfflineSticker(row, signal);
                if (await storeOfflineSticker(row, blob, signal)) result.saved++;
                else result.skipped++;
            } catch (error) {
                if (signal.aborted) return;
                result.failed++;
                console.warn('[Emoji] offline original save failed', { table: 'emojis', error });
            }
            onProgress({ ...result });
            trace.step('保存原图', result.saved + result.skipped + result.failed, targets.length, '张');
        }
    }
    try {
        await Promise.all(Array.from({ length: Math.min(4, targets.length) }, worker));
        return result;
    } finally { trace.clear(); }
}
