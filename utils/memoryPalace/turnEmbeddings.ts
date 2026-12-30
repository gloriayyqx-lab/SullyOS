import { getEmbeddings } from './embedding';

// A shared batch is cancelled only when its last consumer leaves.
type Batch = { controller: AbortController; users: number; done: boolean };
type Task = { batch: Batch; result: Promise<Float32Array> };
export function createTurnEmbeddings(embed = getEmbeddings, inFlightOnly = false): typeof getEmbeddings {
    const pending = new Map<string, Task>();
    return async (texts, config, signal) => {
        if (signal?.aborted) throw new DOMException('已取消','AbortError');
        const scope = JSON.stringify([config.baseUrl, config.model, config.dimensions, config.apiKey]);
        const key = (text: string) => scope + '\n' + text;
        const missing = [...new Set(texts.filter(text => {
            const task = pending.get(key(text));
            return !task || task.batch.controller.signal.aborted;
        }))];
        if (missing.length) {
            const batch = { controller:new AbortController(), users:0, done:false };
            const work = embed(missing, config, batch.controller.signal).finally(()=>{ batch.done=true; });
            missing.forEach((text, i) => {
                const id = key(text);
                const clear = () => { if (pending.get(id)?.batch===batch) pending.delete(id); };
                const result = work.then(rows => {
                    if (!rows[i]?.length) throw new Error('缺少查询向量');
                    if (inFlightOnly) clear();
                    return rows[i];
                }).catch(error => { clear(); throw error; });
                pending.set(id, {batch,result});
            });
        }
        const tasks=texts.map(text=>pending.get(key(text))!);
        const batches=new Set(tasks.map(t=>t.batch));
        for (const batch of batches) batch.users++;
        let cancel: () => void;
        const stopped=new Promise<never>((_,reject)=>{
            cancel=()=>reject(new DOMException('已取消','AbortError'));
            signal?.addEventListener('abort',cancel,{once:true});
        });
        try {
            return await Promise.race([Promise.all(tasks.map(t=>t.result)),stopped]);
        } finally {
            signal?.removeEventListener('abort',cancel!);
            for (const batch of batches) if (--batch.users===0 && !batch.done) batch.controller.abort();
        }
    };
}
