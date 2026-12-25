import type { Message, StoryTheaterEntry, StoryArchiveReviewItem } from '../types';
import { parseLocalDateKey } from './localDate';

/** One absolute Gregorian day, optionally followed by the official scene clock. */
export function storyDateKey(value: unknown): string {
    if (typeof value !== 'string') return '';
    const parts = /^(\d{4})(?:年|-)(\d{1,2})(?:月|-)(\d{1,2})(?:日)?(?:[T\s·]+(?:(?:星期|周)[一二三四五六日天][\s·]+)?(?:[01]?\d|2[0-3]):[0-5]\d)?$/u.exec(value.trim());
    if (!parts) return '';
    const key = `${parts[1]}-${parts[2].padStart(2, '0')}-${parts[3].padStart(2, '0')}`;
    return parseLocalDateKey(key) ? key : '';
}

/** Only the top-level opening scene, never a date in dialogue or a mini-theater. */
export function sceneStoryTime(message: Partial<Pick<Message, 'role' | 'content'>>): string {
    if (message.role !== 'assistant' || typeof message.content !== 'string') return '';
    const scene = /^\s*<scene_header\b[^>]*>([\s\S]*?)<\/scene_header\s*>/i.exec(message.content)?.[1];
    const time = scene && /<time\b[^>]*>([^<]*)<\/time\s*>/i.exec(scene)?.[1]?.trim();
    return time && storyDateKey(time) ? time : '';
}

export function autoShareRecipient(entry: Pick<StoryTheaterEntry, 'writesToCharacterMemory' | 'branch' | 'archiveStrategy' | 'characterIds' | 'autoShareStoryMemory'>): string | undefined {
    return !entry.writesToCharacterMemory && !entry.branch && entry.archiveStrategy === 'summary'
        && entry.characterIds?.length === 1 && entry.autoShareStoryMemory === true ? entry.characterIds[0] : undefined;
}

/** For unreviewed batches, never trust a model-invented calendar day. Coalesce
 * consecutive same-day events to limit conversion calls; unknown dates stay manual. */
export function groupDatedStoryItems(items: StoryArchiveReviewItem[], knownDays: Set<string>): StoryArchiveReviewItem[] {
    const result: StoryArchiveReviewItem[] = [];
    for (const item of items) {
        const day = storyDateKey(item.storyDate);
        const date = knownDays.has(day) ? day : '';
        const content = date || !item.storyDate ? item.content : `【待确认剧情时间：${item.storyDate}】${item.content}`;
        const previous = result.at(-1);
        if (date && previous?.storyDate === date && previous.content.length + content.length + 2 <= 18000) previous.content += '\n\n' + content;
        else result.push({ ...item, storyDate: date, content });
    }
    return result;
}
