import type { CharacterProfile, Message } from '../types';
import { storyArchiveFloorTimes } from './storyChronology';
import type { StoryTheaterEntry } from '../types';

export function storyAnchorPrompt(actors: CharacterProfile[], history: Message[]) {
    const round = 1 + history.filter(row => row.role === 'assistant').length;
    const lines = actors.flatMap(actor => {
        const text = typeof actor.storyPersonalityAnchor === 'string' ? actor.storyPersonalityAnchor.trim() : '';
        const period = [3, 5, 10].includes(actor.storyAnchorInterval ?? 0) ? actor.storyAnchorInterval! : 1;
        if (!text || (round - 1) % period) return [];
        return [actor.name + '（仅此角色）\n' + text];
    });
    return lines.length ? ['### 核心人格锚点', '只用于对应人物的行为与措辞，不朗读设定，不把设定当成亲历事实。尊重已经发生的剧情变化，其他人物不共享其认知。', ...lines].join('\n') : '';
}

export type ManualRange = { first: number; last: number; count: number };
export function selectManualRange(rows: Message[], range?: ManualRange, preview = false) {
    if (!range) return rows;
    const start = rows.findIndex(row => row.id === range.first);
    const batch = rows.slice(start, start + range.count);
    if (start < 0 || (!preview && start !== 0) || !Number.isSafeInteger(range.count) || range.count < 1
        || batch.length !== range.count || batch.at(-1)?.id !== range.last)
        throw new Error('未归档楼层已变化，请重新选择范围');
    if (batch.at(-1)?.role !== 'assistant') throw new Error('请以剧场回复作为结束楼层');
    return batch;
}

export function pendingFloorOptions(entry: StoryTheaterEntry, history: Message[]) {
    const pending = history.filter(row => !row.metadata?.theaterArchived);
    if (!pending.length) return [];
    const times = storyArchiveFloorTimes(entry, history, pending);
    return pending.map(row => ({ id: row.id, reply: row.role === 'assistant', date: times.get(row.id) || '' }));
}
