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

/** Render the story's calendar day without changing the saved clock or free-form dates. */
export function formatStoryWeekday(value: string): string {
    const key = storyDateKey(value);
    const date = key && parseLocalDateKey(key);
    if (!date) return value;
    const clock = value.trim().match(/\d{1,2}:\d{2}$/)?.[0];
    return [key, '星期' + '日一二三四五六'[date.getDay()], clock].filter(Boolean).join(' ');
}

/** Exact standalone transport labels, not quoted dialogue or ordinary prose. */
export const stripLegacyStoryHistoryLabel = (text: string): string => text
    .replace(/^[\t ]*\[上一[层段]剧场正文\][\t ]*(?:\r?\n|$)/gm, '');

/** Remove a metadata-only preamble when the opening scene already supplies a
 * time. Keep a standalone date if it is the only date, and never touch dates
 * inside the narrative or change the scene's authoritative time. */
export function cleanStoryRuntimeScaffolding(text: string): string {
    const clean = stripLegacyStoryHistoryLabel(text);
    const prefix = /^(?:\s*【剧情时间[：:][^】\r\n]+】[\t ]*(?:\r?\n|$))+/u.exec(clean);
    if (!prefix) return clean;
    const tail = clean.slice(prefix[0].length).trimStart();
    const scene = /^<scene_header\b[^>]*>([\s\S]*?)<\/scene_header\s*>/i.exec(tail)?.[1];
    const time = scene && /<time\b[^>]*>([^<]*)<\/time\s*>/i.exec(scene)?.[1]?.trim();
    // A scene with just “深夜” or “09:20” may not carry the calendar date at all.
    // Never discard a more informative standalone date in that case.
    const labels = [...prefix[0].matchAll(/【剧情时间[：:]([^】\r\n]+)】/gu)].map(match => match[1].trim());
    const carriesClock = (value: string) => /\d{1,2}:\d{2}$/.test(value);
    return time && labels.every(label => label === time || (storyDateKey(label) && storyDateKey(time)
        && (!carriesClock(label) || carriesClock(time)))) ? tail : clean;
}

/** Shared with display parsing so nested scene tags cannot move the clock. */
export const storyBlockPattern = () => /<(scene_header|story_text|backstage|mind_weather|worldline|world_line|shot_debts|mini_theater|reply_choices|affinity_panel)\b[^>]*>([\s\S]*?)<\/\1\s*>/gi;

/** Require an opening header. A floor continues from its last valid scene. */
export function sceneStoryTime(message: Partial<Pick<Message, 'role' | 'content'>>): string {
    if (message.role !== 'assistant' || typeof message.content !== 'string') return '';
    const source = cleanStoryRuntimeScaffolding(message.content).trimStart();
    if (!/^<scene_header\b/i.test(source)) return '';
    let last = '';
    for (const [, tag, body] of source.matchAll(storyBlockPattern())) {
        if (tag.toLowerCase() !== 'scene_header') continue;
        const time = /<time\b[^>]*>([^<]*)<\/time\s*>/i.exec(body)?.[1]?.trim();
        if (time && storyDateKey(time)) last = time;
    }
    return last;
}

export function autoShareRecipient(entry: Pick<StoryTheaterEntry, 'writesToCharacterMemory' | 'branch' | 'archiveStrategy' | 'characterIds' | 'autoShareStoryMemory'>): string | undefined {
    return !entry.writesToCharacterMemory && !entry.branch && entry.archiveStrategy === 'summary'
        && entry.characterIds?.length === 1 && entry.autoShareStoryMemory === true ? entry.characterIds[0] : undefined;
}

/** Display-only opt-in never grants permission to write character memory. */
export function shouldInjectStorySceneHeader(entry: Pick<StoryTheaterEntry, 'writesToCharacterMemory' | 'branch' | 'archiveStrategy' | 'characterIds' | 'autoShareStoryMemory' | 'showStorySceneHeader'>): boolean {
    return !entry.writesToCharacterMemory && (entry.showStorySceneHeader === true || !!autoShareRecipient(entry));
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
