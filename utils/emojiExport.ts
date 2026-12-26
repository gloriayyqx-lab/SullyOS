import { createBackupArchive } from './backupArchive';
import type { Emoji, EmojiCategory } from '../types';
import { getBlobForRef, isBlobRef } from './blobRef';
import { fetchBlobForShare } from './shareExport';
import { isRemoteEmoji, stickerLink } from './emojiOriginals';
import { startStepTrace } from './taskTrace';

const safeName = (name: string) => name.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/g, '').slice(0, 100) || '表情';

export async function emojiExtension(blob: Blob): Promise<string> {
    const bytes = new Uint8Array(await blob.slice(0, 16).arrayBuffer());
    const header = String.fromCharCode(...bytes);
    if (header.startsWith('GIF87a') || header.startsWith('GIF89a')) return 'gif';
    if (bytes[0] === 137 && header.slice(1, 4) === 'PNG') return 'png';
    if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'jpg';
    if (header.startsWith('RIFF') && header.slice(8, 12) === 'WEBP') return 'webp';
    const extension = ({ 'image/png': 'png', 'image/gif': 'gif', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/avif': 'avif', 'image/heic': 'heic', 'image/heif': 'heif', 'image/svg+xml': 'svg', 'image/bmp': 'bmp', 'image/x-icon': 'ico' } as Record<string, string>)[blob.type.split(';')[0]];
    if (!extension) throw new Error('无法识别图片原始格式');
    return extension;
}

export const packManifest = 'sully-stickers.json';

/** Default exports keep links; explicit offline exports preserve every original image. */
export async function prepareEmojiExport(emojis: Emoji[], title = '表情包', groups?: EmojiCategory[], signal = new AbortController().signal, offline = false) {
    if (!emojis.length) throw new Error('没有可下载的表情');
    const zip = createBackupArchive();
    const manifest: (({path:string; sourceUrl?:string} | {url:string}) & {name:string; group:string})[] = [];
    let hasLinks = false;
    const groupNames = new Map(groups?.map(g => [g.id,g.name]));
    const used = new Set<string>();
    let single: { blob: Blob; fileName: string } | undefined;
    let render: ReturnType<typeof import('./desktopPet/exportOriginal').createOriginalRenderer> | undefined;
    const trace = offline ? startStepTrace('stickerExport') : undefined;
    let completed = 0;
    trace?.step('读取原图', 0, emojis.length, '张');
    try {
        for (const emoji of emojis) {
            signal.throwIfAborted();
            const label = { name: emoji.name, group: groupNames.get(emoji.categoryId || 'default') || '默认' };
            const link = stickerLink(emoji);
            if (link && !offline) {
                hasLinks = true;
                manifest.push({ ...label, url: link });
                continue;
            }
            let blob: Blob | null | undefined;
            if (link && offline) {
                try {
                    blob = await (await import('./emojiOffline')).readOfflineSticker(emoji, signal);
                } catch (error) {
                    signal.throwIfAborted();
                    throw new Error(`表情「${emoji.name}」无法取得原图，离线包未生成`, { cause: error });
                }
            }
            if (!blob && emoji.chibiSource) {
                // Old backups or a missing authoring asset still have a usable chat copy.
                try {
                    render ??= (await import('./desktopPet/exportOriginal')).createOriginalRenderer(signal);
                    blob = await render(emoji.chibiSource);
                } catch (error) { signal.throwIfAborted(); console.warn('[Emoji] authoring original export failed', { error }); }
            }
            signal.throwIfAborted();
            blob ??= isBlobRef(emoji.url) ? await getBlobForRef(emoji.url)
                : emoji.url ? await fetchBlobForShare(emoji.url) : null;
            if (!blob?.size) throw new Error(`表情「${emoji.name}」的原文件已丢失`);
            const ext = await emojiExtension(blob);
            const base = safeName(emoji.name).replace(/\.(png|gif|jpe?g|webp|avif|heic|heif|svg|bmp|ico)$/i, '');
            let fileName = `${base}.${ext}`, suffix = 2;
            while (used.has(fileName.toLowerCase())) fileName = `${base}_${suffix++}.${ext}`;
            used.add(fileName.toLowerCase());
            single = { blob, fileName };
            const sourceUrl = link || (emoji.offlineSourceUrl && isRemoteEmoji(emoji.offlineSourceUrl) ? emoji.offlineSourceUrl : undefined);
            if (emojis.length > 1 || (offline && sourceUrl)) {
                zip.fileBlob(fileName, blob, {compression:'STORE'});
                manifest.push({ ...label, path: fileName, ...(sourceUrl ? { sourceUrl } : {}) });
                if (sourceUrl) hasLinks = true; // Version 2 accepts optional source identity for file entries.
            }
            trace?.step('读取原图', ++completed, emojis.length, '张');
        }
        if (emojis.length === 1 && single && !manifest.length) return single;
        zip.file(packManifest, JSON.stringify({format:'sully-stickers',version:hasLinks ? 2 : 1,items:manifest}));
        trace?.step('打包原图');
        return { blob: await zip.generateBlob(), fileName: `${safeName(emojis.length === 1 ? emojis[0].name : title)}.zip` };
    } finally { trace?.clear(); }
}
