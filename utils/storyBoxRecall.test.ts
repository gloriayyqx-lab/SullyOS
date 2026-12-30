import 'fake-indexeddb/auto';
import { removeBoxVectors, loadBoxVectors } from './storyBoxCache';
import { describe, expect, it, vi } from 'vitest';
import { getEmbeddings } from './memoryPalace/embedding';
import { createTurnEmbeddings } from './memoryPalace/turnEmbeddings';
import { recallBoxes, boxPrompt } from './storyBoxRecall';
import { estimateStoryTokens } from './storyTheater';

vi.mock('./memoryPalace/embedding', () => ({ getEmbeddings:vi.fn(), cosineSimilarity:()=>0.5 }));
const config = {baseUrl:'test',apiKey:'test',model:'test'} as Parameters<typeof recallBoxes>[4];
const boxes = Array.from({length:30},(_,i)=>({id:String(i),summary:'日'.repeat(440)+i}));
describe('虚构剧场事件盒',()=>{
    it('重进复用本地索引，按内容和模型更新，隔离剧场并支持删除',async()=>{
        const embed=vi.mocked(getEmbeddings).mockReset().mockImplementation(async ts=>ts.map(()=>new Float32Array([1])));
        const run=async (id:string,data=boxes,model='test')=>{
            embed.mockClear();
            await recallBoxes(data,'打拳','',new Map(),{...config!,model},undefined,id);
            return embed.mock.calls.map(c=>c[0].length);
        };
        expect(await run('a')).toEqual([30,1]);
        expect(await run('a')).toEqual([1]);
        expect(await run('b')).toEqual([30,1]);
        const edited=[{id:'0',summary:'新摘要'},...boxes.slice(1)];
        expect(await run('a',edited)).toEqual([1,1]);
        expect(await run('a',edited,'new')).toEqual([30,1]);
        expect(await run('a',edited,'new')).toEqual([1]);
        const rows=await loadBoxVectors('a',new Set(edited.map(b=>b.id)));
        expect(Object.keys(rows.get('0')!).sort()).toEqual(['digest','id','theater','vector']);
        await removeBoxVectors('a');
        expect(await run('a',edited,'new')).toEqual([30,1]);
        expect(await run('b')).toEqual([1]);
        embed.mockClear();
    });
    it('短档原样保留，无需索引',async()=>{
        const r = await recallBoxes(boxes.slice(0,1),'你好','',new Map(),config);
        expect(boxPrompt(r.items)).toBe('### 常驻事件盒\n事件盒 1：'+boxes[0].summary);
        expect(getEmbeddings).not.toHaveBeenCalled();
    });
    it('向量失败时保留当前关键词、关联更新和最近剧情',async()=>{
        vi.mocked(getEmbeddings).mockRejectedValueOnce(new Error());
        const data = boxes.map(b=>({...b}));
        data[0].summary='梁景和打拳';
        data[8].summary='梁景和已取消约定';
        const r=await recallBoxes(data,'梁景和打拳','日日',new Map(),config);
        expect(r.items.map(x=>x.number)).toEqual(expect.arrayContaining([1,9,30]));
        expect(r.items.find(x=>x.number===9)?.reason).toContain('关联');
        expect(r.count).toBeLessThanOrEqual(8000);
        expect(r.count).toBe(estimateStoryTokens(boxPrompt(r.items)));
    });
    it('超长单盒保留结尾且不改原文',async()=>{
        const summary='字'.repeat(10000)+'结尾';
        const r=await recallBoxes([{id:'1',summary}],'','',new Map());
        expect(r.items[0].text.endsWith('结尾')).toBe(true);
        expect(r.count).toBeLessThanOrEqual(4500);
    });
    it('继续只查询近期语境，重试复用向量，修改后增量更新',async()=>{
        const embed=vi.mocked(getEmbeddings).mockReset().mockImplementation(async ts=>ts.map(()=>new Float32Array([1])));
        const cache=new Map();
        await recallBoxes(boxes,'','上文',cache,config);
        await recallBoxes(boxes,'','上文',cache,config);
        expect(embed.mock.calls.map(c=>c[0].length)).toEqual([30,1,1]);
        await recallBoxes([{id:'0',summary:'更正'},...boxes.slice(1)],'打拳','上文',cache,config);
        expect(embed.mock.calls.slice(-2).map(c=>c[0])).toEqual([['更正'],['打拳','打拳\n上文']]);
    });
    it('角色已查询的输入可复用，事件盒只补查不同的语境',async()=>{
        const api=vi.mocked(getEmbeddings).mockReset().mockImplementation(async ts=>ts.map(()=>new Float32Array([1])));
        const cache=new Map();
        await recallBoxes(boxes,'','上文',cache,config);
        api.mockClear();
        const embed=createTurnEmbeddings();
        await Promise.all([
            embed(['打拳'],config!),
            recallBoxes(boxes,'打拳','上文',cache,config,undefined,undefined,embed),
        ]);
        expect(api.mock.calls.map(c=>c[0])).toEqual([['打拳'],['打拳\n上文']]);
    });
});
