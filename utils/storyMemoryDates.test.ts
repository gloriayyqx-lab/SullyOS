import { describe, expect, it } from 'vitest';
import { autoShareRecipient, groupDatedStoryItems, sceneStoryTime, storyDateKey } from './storyMemoryDates';
import { formatMemoryNodeDate } from './memoryPalace/memoryDate';
import type { MemoryNode } from './memoryPalace/types';

describe('虚构日期与自动写入边界', () => {
    it('识别官方中文场景条、单日及 ISO 时刻，不猜测模糊或范围日期', () => {
        for (const input of ['2025年2月3日 · 星期一 · 23:40', '2025-02-03T23:40', '2025-02-03']) expect(storyDateKey(input)).toBe('2025-02-03');
        for (const input of ['2025-02-30', '2025年2月3日 · 星期一 · 24:30', '昨天', '2025-02-03至2025-02-04']) expect(storyDateKey(input)).toBe('');
        const content = '<scene_header><time>2025年2月3日 · 星期一 · 23:40</time><place>香港·中环</place></scene_header><story_text>后来回想 2020 年。</story_text>';
        expect(sceneStoryTime({role:'assistant',content})).toContain('2025年2月3日');
        expect(sceneStoryTime({role:'user',content})).toBe('');
        expect(sceneStoryTime({role:'assistant',content:'<story_text>梦境</story_text>'+content})).toBe('');
        expect(sceneStoryTime({role:'assistant',content:'[上一层剧场正文]\n[上一段剧场正文]\n【剧情时间：2025-02-02 22:00】\n'+content})).toContain('2025年2月3日');
    });
    it('同日合并、跨日分开，未经原文证实的日期不自动写入', () => {
        const items = ['2025-02-03','2025年2月3日','2025-02-04','2025-02-09','次日'].map((storyDate,i)=>({id:String(i),storyDate,content:String(i)}));
        const result=groupDatedStoryItems(items,new Set(['2025-02-03','2025-02-04']));
        expect(result.map(item=>item.storyDate)).toEqual(['2025-02-03','2025-02-04','','']);
        expect(result[0].content).toBe('0\n\n1');
        expect(result[2].content).toContain('2025-02-09');
    });
    it('只对单角色主线事件盒开启，召回不生成现实相对距离', () => {
        const entry={writesToCharacterMemory:false,autoShareStoryMemory:true,archiveStrategy:'summary' as const,characterIds:['actor']};
        expect(autoShareRecipient(entry)).toBe('actor');
        expect(autoShareRecipient({...entry,characterIds:['actor','other']})).toBeUndefined();
        expect(autoShareRecipient({...entry,archiveStrategy:'vector'})).toBeUndefined();
        expect(autoShareRecipient({...entry,writesToCharacterMemory:true})).toBeUndefined();
        expect(formatMemoryNodeDate({origin:'system',content:'【剧情《雨夜》的经历】【剧情日期：2025-02-03】归家',createdAt:new Date(2025,1,3,12).getTime()} as MemoryNode)).toBe('剧情日期：2025-02-03');
        expect(formatMemoryNodeDate({origin:'system',content:'【剧情《雨夜》的经历】19:30，归家',createdAt:new Date(2025,1,3,12).getTime()} as MemoryNode)).toBe('剧情日期：2025-02-03');
    });
});
