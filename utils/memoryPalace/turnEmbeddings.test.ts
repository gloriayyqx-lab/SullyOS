import { expect, it, vi } from 'vitest';
import { createTurnEmbeddings } from './turnEmbeddings';

const config = { baseUrl:'test', model:'a', apiKey:'test', dimensions:1 };
const encode = async (texts:string[]) => texts.map(t=>new Float32Array([t.length]));

it('并发查询只提交缺少的文本，保留原顺序和重复项', async () => {
    const api = vi.fn(encode);
    const embed = createTurnEmbeddings(api);
    const [actor,boxes] = await Promise.all([
        embed(['打拳','林珞家','打拳'],config),
        embed(['林珞家','拳'],{...config}),
    ]);
    expect(api.mock.calls.map(c=>c[0])).toEqual([['打拳','林珞家'],['拳']]);
    expect(actor.map(v=>v[0])).toEqual([2,3,2]);
    expect(boxes.map(v=>v[0])).toEqual([3,1]);
    await embed(['林珞家'],config);
    expect(api).toHaveBeenCalledTimes(2);
});

it('失败可重试，不跨轮次、端点、密钥、维度、模型或文本复用', async () => {
    const api = vi.fn(encode).mockRejectedValueOnce(new Error('offline'));
    const embed = createTurnEmbeddings(api);
    await expect(embed(['a'],config)).rejects.toThrow('offline');
    await embed(['a'],config);
    for (const patch of [{baseUrl:'b'},{apiKey:'b'},{dimensions:2},{model:'b'}]) {
        await embed(['a'],{...config,...patch});
    }
    await embed(['a '],config);
    await createTurnEmbeddings(api)(['a'],config);
    expect(api).toHaveBeenCalledTimes(8);
});
