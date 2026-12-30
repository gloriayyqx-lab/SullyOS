import { boxDigest, loadBoxVectors, saveBoxVectors } from './storyBoxCache';
import { BoxKeywords } from './storyBoxKeywords';
import { createTurnEmbeddings } from './memoryPalace/turnEmbeddings';
import { tokenize } from './memoryPalace/bm25';
import { cosineSimilarity, getEmbeddings } from './memoryPalace/embedding';
import type { EmbeddingConfig } from './memoryPalace/types';
import { estimateStoryTokens as tokens } from './storyTheater';

export const BOX_LIMIT = 8000;
const header = '### 常驻事件盒\n';
type Item = { number: number; text: string; reason: string };
export type BoxReport = { mode: string; items: Item[]; total: number; count: number };
export const boxLine = (item: Item) => '事件盒 ' + item.number + '：' + item.text;
export const boxPrompt = (items: Item[]) => items.length ? header + items.map(boxLine).join('\n\n') : '';

// Only cache archive vectors. The caller owns the cache for one theater session.
export type BoxCache = Map<string, { text: string; vector: Float32Array }>;
const indexes = new WeakMap<BoxCache,BoxKeywords>();
const jobs = new Map<string,{embed:typeof getEmbeddings; users:number}>();
const cooldown = new Map<string,number>();
const clean = (s:string) => s.replace(/^【\d{4}-\d\d-\d\d】/, '');

async function runVectors(ids:string[], texts:string[], queries:string[], cache:BoxCache,
    config:EmbeddingConfig, parent?:AbortSignal, theater?:string, embedQueries=getEmbeddings) {
    const scope = JSON.stringify([theater,config.baseUrl,config.model,config.dimensions]);
    if (parent?.aborted || (theater && (cooldown.get(scope)||0)>Date.now())) throw new Error('向量检索暂停');
    const job = jobs.get(scope) || { embed:createTurnEmbeddings(getEmbeddings,true), users:0 };
    jobs.set(scope,job);
    job.users++;
    const controller = new AbortController();
    const stop = () => controller.abort();
    parent?.addEventListener('abort',stop,{once:true});
    const timer = setTimeout(stop, queries.length ? 8000 : 30000);
    try {
        const cancelled = new Promise<never>((_,reject)=>controller.signal.addEventListener('abort',
            ()=>reject(new DOMException('已取消','AbortError')),{once:true}));
        return await Promise.race([cancelled,vectors(ids,texts,queries,cache,config,controller.signal,theater,embedQueries,job.embed)]);
    } catch (err) {
        if (theater && !parent?.aborted) {
            const until=Date.now()+15000;
            cooldown.set(scope,until);
            setTimeout(()=>{ if (cooldown.get(scope)===until) cooldown.delete(scope); },15000);
        }
        throw err;
    } finally {
        clearTimeout(timer);
        parent?.removeEventListener('abort',stop);
        if (--job.users===0) jobs.delete(scope);
    }
}

export async function warmStoryBoxes(theater:string, boxes:{id:string;summary?:string}[], config:EmbeddingConfig, signal:AbortSignal) {
    if (!boxes.length) return;
    await runVectors(boxes.map(b=>b.id),boxes.map(b=>clean(b.summary||'')),[],new Map(),config,signal,theater);
}

async function vectors(ids: string[], texts: string[], queries: string[], cache: BoxCache,
    config: EmbeddingConfig, signal?: AbortSignal, theater?: string, embedQueries = getEmbeddings, embedBoxes = getEmbeddings) {
    const keys = ids.map(id => JSON.stringify([theater, config.baseUrl, config.model, config.dimensions, id]));
    const live = new Set(keys);
    for (const key of cache.keys()) if (!live.has(key)) cache.delete(key);
    const cold = keys.flatMap((key, i) => cache.get(key)?.text === texts[i] ? [] : [i]);
    const hashes = new Map<number,string>();
    if (theater && cold.length) {
        try {
            const rows = await loadBoxVectors(theater,new Set(cold.map(i=>ids[i])));
            await Promise.all(cold.map(async i => {
                const digest = await boxDigest(JSON.stringify([keys[i],texts[i]]));
                hashes.set(i,digest);
                const row = rows.get(ids[i]);
                if (row?.digest === digest && row.vector instanceof Float32Array && row.vector.length) {
                    cache.set(keys[i],{text:texts[i],vector:row.vector});
                }
            }));
        } catch { /* Private browsing or storage unavailable: use session cache. */ }
    }
    const missing = cold.filter(i => cache.get(keys[i])?.text !== texts[i]);
    for (let i = 0; i < missing.length; i += 30) {
        if (signal?.aborted) throw new Error('停止索引');
        const batch = missing.slice(i, i + 30);
        const result = await embedBoxes(batch.map(j => texts[j]), config, signal);
        if (signal?.aborted) throw new Error('停止索引');
        batch.forEach((j, p) => cache.set(keys[j], { text: texts[j], vector: result[p] }));
        if (theater && hashes.size) {
            await saveBoxVectors(batch.flatMap((j,p) => hashes.has(j)
                ? [{theater,id:ids[j],digest:hashes.get(j)!,vector:result[p]}] : [])).catch(()=>undefined);
        }
    }
    if (signal?.aborted) throw new Error('停止检索');
    if (!queries.length) return [];
    const queryVectors = await embedQueries(queries, config, signal);
    return queryVectors.map(q => keys.map(key => cosineSimilarity(q, cache.get(key)!.vector)));
}

export async function recallBoxes(boxes: {id: string; summary?: string}[], input: string, previous: string,
    cache: BoxCache, config?: EmbeddingConfig, signal?: AbortSignal, theater?: string, embedQueries = getEmbeddings): Promise<BoxReport> {
    const all = boxes.map((box,i) => ({ number:i + 1, text:box.summary || '', reason:'全量' }));
    const total = tokens(boxPrompt(all));
    const report = (items: Item[], mode: string) => ({ items, total, mode, count: tokens(boxPrompt(items)) });
    if (total <= BOX_LIMIT) return report(all, '全部携带');

    const picked = new Map<number, Item>();
    // Round only once for the complete block, including separators.
    const units = (s: string) => s.length + 3 * (s.match(/[\u3400-\u9fff\uf900-\ufaff]/g) || []).length;
    let used = units(header);
    const add = (i: number, reason: string, limit = BOX_LIMIT) => {
        if (picked.has(i)) return true;
        const item = { ...all[i], reason };
        const cost = units(boxLine(item)) + (picked.size ? 2 : 0);
        if (used + cost > limit * 4) return false;
        used += cost;
        picked.set(i, item);
        return true;
    };
    for (let i = all.length - 1; i >= 0; i--) {
        if (add(i, '近期', 4500)) continue;
        if (!picked.size && !add(i, '近期')) {
            // Preserve the end of an oversized latest event without changing the archive.
            const tail = Array.from(all[i].text);
            let lo = 0, hi = tail.length;
            while (lo + 1 < hi) {
                const mid = Math.floor((lo + hi) / 2);
                if (tokens(boxPrompt([{...all[i], text:'…' + tail.slice(-mid).join('')}])) <= 4500) lo = mid;
                else hi = mid;
            }
            picked.set(i, {...all[i], text:'…' + tail.slice(-lo).join(''), reason:'近期节选'});
            used = units(boxPrompt([...picked.values()]));
        }
        break;
    }
    const tail = previous.split(/【[^】]*心声|```/)[0].trim().slice(-180);
    const queries = [...new Set([input.trim(), (input + '\n' + tail).trim()].filter(Boolean))];
    const texts = all.map(x => clean(x.text));
    const ids = boxes.map(b=>b.id);
    const index = indexes.get(cache) || new BoxKeywords();
    indexes.set(cache,index);
    index.update(ids,texts);
    let semantic: number[][] = [];
    let mode = '本地关键词';
    if (queries.length && config?.baseUrl && config.apiKey && config.model) {
        try {
            semantic = await runVectors(ids,texts,queries,cache,config,signal,theater,embedQueries);
            mode = '向量＋关键词';
        } catch {
            mode = '向量暂不可用 · 本地关键词';
        }
    }
    const ranks = queries.map((q, j) => {
        const scores = texts.map(() => 0);
        index.rank(q, ids).forEach((i, p) => scores[i] += 1 / (61 + p));
        semantic[j]?.map((score,i) => ({score,i})).sort((a,b) => b.score-a.score)
            .forEach(({i},p) => scores[i] += 1 / (61 + p));
        return scores.map((_,i) => i).filter(i => scores[i] > 0).sort((a,b) => scores[b]-scores[a] || b-a);
    });
    // Distinctive literal matches outweigh scene background. Ignore ubiquitous bigrams.
    const terms = [...new Set(tokenize(input))].filter(t => t.length >= 2 && !/^\d+$/.test(t));
    const lower = texts.map(t => t.toLowerCase());
    const matches = lower.map(t => terms.filter(w => t.includes(w)));
    const freq = new Map<string,number>();
    matches.forEach(list => list.forEach(w => freq.set(w, (freq.get(w) || 0)+1)));
    const rare = matches.map(list => list.filter(w => freq.get(w)! <= Math.max(3, all.length * .25)));
    const queue = new Map<number,string>();
    for (let p=0; p<all.length; p++) ranks.forEach((rank,j) => {
        const i = rank[p];
        if (i !== undefined && !queue.has(i)) queue.set(i,j || !input ? '近期语境' : '本轮输入');
    });
    const ordered = [...queue.keys()].sort((a,b) => rare[b].length - rare[a].length);
    let linked = 0;
    for (const i of ordered) {
        const words = rare[i];
        if (!add(i, words.length ? '命中 ' + words.slice(0,3).join('、') : queue.get(i)!)) continue;
        // Link only later updates sharing a distinctive current-turn clue.
        if (!words.length || linked >= 2) continue;
        for (let k = all.length-1; k>i; k--) {
            if (!rare[k].some(w => words.includes(w)) || !/已|不再|取消|澄清|误会|结束|断联|无联系|改为|确认|实际|决定/.test(texts[k])) continue;
            if (!picked.has(k) && add(k, '关联后续 · 事件盒 ' + (i+1))) linked++;
            break;
        }
    }
    return report([...picked.values()].sort((a,b) => a.number-b.number), mode);
}
