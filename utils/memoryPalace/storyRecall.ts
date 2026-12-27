import type { CharacterProfile, StoryTheaterEntry } from '../../types';
import { getLocalDateKey } from '../localDate';
import { storyDateKey } from '../storyMemoryDates';
import { effectiveNodeEventTime, isValidMemoryTimestamp } from './memoryDate';
import type { MemoryNode } from './types';

export type StoryRecall = { cutoff: string; dates: Map<string, string> };

export function storyRecallOptions(entry: StoryTheaterEntry, actor: CharacterProfile, anchor: string, input: string): StoryRecall | undefined {
    if (!entry.carryCharacterMemory || entry.writesToCharacterMemory || !entry.storyMemoryDates) return;
    // Only accept explicit scene directives, never a date mentioned in dialogue or a recollection.
    const override = /^\s*[$＄]?\s*(?:最新时间线为|剧情时间[：:]|(?:时间跳转|剧情快进|推进剧情|时间回溯)到)\s*(\d{4}[-年]\d{1,2}[-月]\d{1,2}日?)(?!\d)/u.exec(input);
    const dates = new Map<string, string>();
    for (const item of actor.memories || []) {
        if (item.palaceMemoryId) dates.set(item.palaceMemoryId, storyDateKey(item.date));
    }
    return { cutoff: storyDateKey(override?.[1]) || storyDateKey(anchor), dates };
}

type Hit = { sourceIds: string[]; guaranteed: boolean };
const snapshot = /^【共同经历截至\s*(\d{4}[-年]\d{1,2}[-月]\d{1,2}日?)(?:\s+([0-2]?\d:[0-5]\d))?/u;

// Expanded event boxes share the same per-node budget, including sticky notes.
export function storyRecallRows(nodes: MemoryNode[], hits: Hit[], charId: string, options: StoryRecall, now: number, cap: number) {
    const { cutoff, dates } = options;
    const rows = nodes.flatMap(node => {
        if (node.charId !== charId || node.archived || !node.content.trim()) return [];
        const content = node.content.trim();
        const chat = /^【私聊记录日期[:：]/u.test(content) || content.includes('不等同于主线剧情日期');
        const mark = chat ? null : content.match(snapshot);
        const stamp = effectiveNodeEventTime(node);
        const stored = dates.get(node.id) || (isValidMemoryTimestamp(stamp) ? getLocalDateKey(new Date(stamp)) : '');
        const explicit = mark ? storyDateKey(mark[1]) : '';
        const day = explicit || stored;
        if (cutoff && day > cutoff) return [];
        return [{ node, day, chat, content, key: explicit ? explicit + ' ' + (mark?.[2] || '').padStart(5, '0') : '' }];
    });
    const byId = new Map(rows.map(row => [row.node.id, row]));
    const selected: { id: string; day: string; line: string }[] = [];
    const seen = new Set<string>();
    let remaining = 3000;
    function add(row?: typeof rows[number]) {
        if (!row || selected.length >= Math.min(cap, 15)) return false;
        const { node, content, day, chat } = row;
        const key = content.replace(/\s+/g, '');
        if (seen.has(key)) return false;
        const label = chat ? '私聊日期，非主线' : row.key ? '关系与经历汇总' : node.isBoxSummary ? '事件摘要' : '';
        const line = '[' + [day || '日期不明', label, (node.pinnedUntil || 0) > now ? '置顶' : ''].filter(Boolean).join('｜') + '] ' + content;
        if (line.length + 1 > remaining) return false;
        remaining -= line.length + 1;
        seen.add(key);
        selected.push({ id: node.id, day: chat ? '' : day, line });
        return true;
    }
    const ranked = hits.flatMap(h => h.sourceIds.map(id => byId.get(id)));
    const latest = rows.filter(r => r.key).sort((a,b) => b.key.localeCompare(a.key))[0];
    if (cutoff) add(latest);
    const pins = rows.filter(r => (r.node.pinnedUntil || 0) > now && (!r.key || r === latest))
        .sort((a,b) => b.day.localeCompare(a.day));
    if (!selected.length) add(pins[0]);
    for (const hit of hits) if (hit.guaranteed) hit.sourceIds.forEach(id => add(byId.get(id)));
    if (cutoff) {
        const recent = rows.filter(r => !r.chat && !r.key && dates.get(r.node.id) && !r.node.isBoxSummary)
            .sort((a,b) => b.day.localeCompare(a.day));
        let count = 0;
        for (const row of recent) if (add(row) && ++count === 3) break;
    }
    pins.forEach(add);
    for (const row of ranked) if (!row?.key || row === latest) add(row);
    return selected.sort((a,b) => a.day.localeCompare(b.day));
}
