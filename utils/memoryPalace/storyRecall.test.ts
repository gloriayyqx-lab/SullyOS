import { describe, expect, it, vi } from 'vitest';
import type { CharacterProfile, StoryTheaterEntry } from '../../types';
import type { MemoryNode, ScoredMemory } from './types';
import { storyRecallOptions, storyRecallRows } from './storyRecall';
import { expandAndFormat } from './formatter';
import { MemoryNodeDB } from './db';

const node = (id: string, content=id, more: Partial<MemoryNode> = {}) => ({
    id, content, charId:'a', createdAt: new Date(2026, 0, 1).getTime(), room:'bedroom', importance:8, ...more,
} as MemoryNode);
const entry = {carryCharacterMemory:true,storyMemoryDates:true} as StoryTheaterEntry;
const actor = {memories:[1,2,3,4,5].map(i=>({palaceMemoryId:String(i),date:'2026-01-0'+i}))} as CharacterProfile;
const opts = storyRecallOptions(entry,actor,'2026-01-04 23:00','继续')!;
const nodes = [
    ...[1,2,3,4,5].map(i=>node(String(i))),
    node('s','【共同经历截至2026-01-03 10:00】已搬家'),
    node('later','【共同经历截至2026-01-05】下一段',{pinnedUntil:999}),
    node('chat','【私聊记录日期：2026-01-01】旧消息'),
    node('other','他人',{charId:'b'}),node('gone','封存',{archived:true}),
];
describe('虚构剧场宫殿日期',()=>{
    it('只在手动开启的虚构剧场生效，跳时与回忆分开',()=>{
        for(const patch of [{writesToCharacterMemory:true},{storyMemoryDates:undefined},{carryCharacterMemory:false}])
            expect(storyRecallOptions({...entry,...patch},actor,'','')).toBeUndefined();
        expect(storyRecallOptions(entry,actor,'上元节','记得2026-01-06吗')?.cutoff).toBe('');
        expect(storyRecallOptions(entry,actor,'上元节','$最新时间线为2027-02-20 （酒庄）')?.cutoff).toBe('2027-02-20');
    });
    it('无匹配也保留汇总和最近三条；无日期不推断当前时间',()=>{
        expect(storyRecallRows(nodes,[],'a',opts,1,15).map(r=>r.id)).toEqual(['2','s','3','4']);
        expect(storyRecallRows(nodes.slice(0,6),[],'a',{...opts,cutoff:''},1,15)).toEqual([]);
    });
    it('按节点过滤展开的事件盒，排除未来、已封存及跨角色数据，正文去重且不截半句',()=>{
        const all=[...nodes,node('duplicate','2'),node('large','字'.repeat(3001))];
        const rows=storyRecallRows(all,[{sourceIds:all.map(n=>n.id),guaranteed:false}],'a',opts,1,15);
        expect(rows.map(r=>r.id)).toEqual(['chat','1','2','s','3','4']);
        expect(rows[0].line).toContain('非主线');
    });
    it('置顶与命中共用15条和字符上限',()=>{
        const many=Array.from({length:40},(_,i)=>node('p'+i,'字'.repeat(180)+i,{pinnedUntil:5}));
        const rows=storyRecallRows(many,[],'a',opts,1,15);
        expect(rows.length).toBe(15);
        expect(rows.map(r=>r.line).join('\n').length).toBeLessThanOrEqual(3000);
    });
    it('实际格式化仅回执注入的条目，默认路径保持原分房间样式',async()=>{
        const read=vi.spyOn(MemoryNodeDB,'getByCharId').mockResolvedValue(nodes);
        const receipt=vi.fn();
        try {
            const hits=[{node:nodes[0],finalScore:1}] as ScoredMemory[];
            const text=await expandAndFormat(hits,'a',[],undefined,15,{storyRecall:opts,onRecallReceipt:receipt});
            expect(text).toContain('[2026-01-03｜关系与经历汇总]');
            expect(text).not.toContain('下一段');
            expect(receipt).toHaveBeenCalledWith(['1','2','s','3','4']);
            const plain=await expandAndFormat(hits,'a',[],undefined,15,{omitDates:true,onRecallReceipt:receipt});
            expect(plain).toContain('重要性: 8');
            expect(plain).not.toContain('已搬家');
        } finally { read.mockRestore(); }
    });
});
