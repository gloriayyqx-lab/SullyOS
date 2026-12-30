import 'fake-indexeddb/auto';
import { it, expect, vi, afterEach } from 'vitest';
import { BoxKeywords } from './storyBoxKeywords';
import { bm25Search } from './memoryPalace/bm25';
import type { MemoryNode } from './memoryPalace/types';
import { createTurnEmbeddings } from './memoryPalace/turnEmbeddings';
import { recallBoxes, warmStoryBoxes } from './storyBoxRecall';

const config={baseUrl:'https://test.invalid/v1',model:'test',dimensions:2,apiKey:'test'};
afterEach(()=>{vi.unstubAllGlobals();vi.useRealTimers();});

it('词频增量更新与原 BM25 排序一致，包括删除修改重排',()=>{
    const index=new BoxKeywords();
    const check=(ids:string[],texts:string[])=>{
        index.update(ids,texts);
        const nodes=texts.map((content,i)=>({id:ids[i],content,tags:[] as string[]} as MemoryNode));
        for(const q of ['打拳','Mochi 打拳','约好打拳 打拳','跳过']){
            expect(index.rank(q,ids).map(i=>ids[i])).toEqual(bm25Search(q,nodes,100).map(r=>r.node.id));
        }
    };
    check(['1','2','3'],['打拳','约好打拳','Mochi']);
    check(['2','3','4'],['Mochi','打拳','打拳']);
});

it('共享查询一方超时不取消另一方，全部取消后中断 HTTP',async()=>{
    let network:AbortSignal|undefined;
    vi.stubGlobal('fetch',vi.fn((_:string,opts:RequestInit)=>new Promise((_,reject)=>{
        network=opts.signal!;
        network.addEventListener('abort',()=>reject(new Error('stop')));
    })));
    const query=createTurnEmbeddings();
    const a=new AbortController(), b=new AbortController();
    const first=query(['打拳'],config,a.signal);
    const second=query(['打拳'],config,b.signal);
    await vi.waitFor(()=>expect(network).toBeDefined());
    a.abort();
    await expect(first).rejects.toThrow();
    expect(network!.aborted).toBe(false);
    b.abort();
    await expect(second).rejects.toThrow();
    expect(network!.aborted).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(1);
});

it('并发预建同盒只发一次请求，下轮只加载新增编号',async()=>{
    const boxes=[{id:'1',summary:'字'.repeat(4100)},{id:'2',summary:'乙'.repeat(4100)}];
    const requests:string[][]=[];
    vi.stubGlobal('fetch',async (_:string,opts:RequestInit)=>{
        const {input}=JSON.parse(String(opts.body));
        requests.push(input);
        await new Promise(r=>setTimeout(r,25));
        return new Response(JSON.stringify({data:input.map((_:string,index:number)=>({index,embedding:[1,0]}))}));
    });
    const signal=new AbortController().signal;
    const cache=new Map();
    await Promise.all([1,2].map(()=>warmStoryBoxes('warm',boxes.slice(0,1),config,signal)));
    expect(requests).toHaveLength(1);
    await recallBoxes(boxes,'打拳','',cache,config,signal,'warm');
    expect(requests.map(q=>q[0][0])).toEqual(['字','乙','打']);
    const spy=vi.spyOn(IDBObjectStore.prototype,'get');
    try {
        await recallBoxes([...boxes,{id:'3',summary:'新'}],'打拳','',cache,config,signal,'warm');
        expect(spy.mock.calls.map(c=>c[0])).toEqual([['warm','3']]);
    } finally { spy.mockRestore(); }
});

it('8 秒超时取消请求，冷却期间走关键词，15 秒后可重试', async()=>{
    vi.useFakeTimers({toFake:['Date','setTimeout','clearTimeout']});
    const boxes=[{id:'1',summary:'打拳'.repeat(2100)},{id:'2',summary:'字'.repeat(4200)}];
    const signals:AbortSignal[]=[];
    vi.stubGlobal('fetch',vi.fn((_:string,opts:RequestInit)=>new Promise((_,reject)=>{
        signals.push(opts.signal!);
        opts.signal!.addEventListener('abort',()=>reject(new Error('stop')));
    })));
    const run=()=>recallBoxes(boxes,'打拳','',new Map(),config,undefined,'timeout');
    const first=run();
    await vi.waitFor(()=>expect(signals.length).toBeGreaterThan(0));
    await vi.advanceTimersByTimeAsync(8001);
    expect((await first).mode).toContain('本地关键词');
    expect(signals.every(s=>s.aborted)).toBe(true);
    const count=signals.length;
    await run();
    expect(signals).toHaveLength(count);
    await vi.advanceTimersByTimeAsync(15001);
    const retry=run();
    await vi.waitFor(()=>expect(signals.length).toBeGreaterThan(count));
    await vi.advanceTimersByTimeAsync(8001);
    await retry;
});
