import { tokenize, K1, B } from './memoryPalace/bm25';

// One index per session. Reuse postings across both queries and subsequent turns.
export class BoxKeywords {
    private docs = new Map<string,{text:string; terms:Set<string>; length:number}>();
    private postings = new Map<string,Map<string,number>>();
    private size = 0;

    private remove(id:string) {
        const doc=this.docs.get(id);
        if (!doc) return;
        this.size-=doc.length;
        for (const term of doc.terms) {
            const list=this.postings.get(term)!;
            list.delete(id);
            if (!list.size) this.postings.delete(term);
        }
        this.docs.delete(id);
    }

    update(ids:string[], texts:string[]) {
        const live=new Set(ids);
        for (const id of this.docs.keys()) if (!live.has(id)) this.remove(id);
        ids.forEach((id,i)=>{
            const text=texts[i];
            if (this.docs.get(id)?.text===text) return;
            this.remove(id);
            const words=tokenize(text);
            this.size+=words.length;
            this.docs.set(id,{text,terms:new Set(words),length:words.length});
            for (const word of words) {
                let list=this.postings.get(word);
                if (!list) this.postings.set(word,list=new Map());
                list.set(id,(list.get(id) || 0)+1);
            }
        });
    }

    rank(query:string, ids:string[]) {
        const scores=new Map<string,number>();
        const n=this.docs.size, avg=this.size/n;
        for (const word of tokenize(query)) {
            const list=this.postings.get(word);
            if (!list) continue;
            const idf=Math.log((n-list.size+0.5)/(list.size+0.5)+1);
            for (const [id,tf] of list) {
                const norm=tf*(K1+1)/(tf+K1*(1-B+B*this.docs.get(id)!.length/avg));
                scores.set(id,(scores.get(id)||0)+idf*norm);
            }
        }
        return ids.map((id,i)=>({i,score:scores.get(id)||0})).filter(x=>x.score>0)
            .sort((a,b)=>b.score-a.score).map(x=>x.i);
    }
}
