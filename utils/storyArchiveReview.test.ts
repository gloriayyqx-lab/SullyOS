import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import JSZip from 'jszip';
import { assembleV2Backup, writeV2Backup } from './backupFormat';
import type { Message, StoryTheaterEntry } from '../types';
import { DB } from './db';
import { MemoryNodeDB, MemoryVectorDB } from './memoryPalace/db';
import { getEmbeddings } from './memoryPalace/embedding';
import { createStoryTheaterDraft, storyTheaterThreadId } from './storyTheater';
import { archiveStoryManually, runStoryAutoArchive, saveStoryTheaterPreservingArchives, unpackLatestStoryArchive } from './storyTheaterArchive';
import { confirmStoryArchiveReview, discardStoryArchiveReview, prepareStoryArchiveReview, saveStoryArchiveReview } from './storyArchiveReview';
import { updateStoryVectorMemory, deleteStoryVectorMemory, listStoryVectorMemories, storyVectorTimelineItems } from './storyTheaterVectorMemory';

vi.mock('./memoryPalace/embedding', async original => ({
    ...await original<typeof import('./memoryPalace/embedding')>(), getEmbeddings: vi.fn(),
}));

const api = { baseUrl: 'https://example.invalid', apiKey: 'test', model: 'mock' };
const embedding = { ...api, dimensions: 2 };
const request = vi.fn();
const completion = (content: string, finish_reason = 'stop') => new Response(JSON.stringify({
    choices: [{ finish_reason, message: { content } }],
}));
const proposal = [{ content: '师兄还玉。', storyDate: '永宁三年' }];
let entry: StoryTheaterEntry;
let thread: string;
let sequence = 0;

function addFloor(role: Message['role'], content: string, storyDate?: string) {
    return DB.saveMessage({ charId: thread, role, type: 'text', content, timestamp: 99,
        metadata: { source: 'story_theater', theaterId: entry.id, theaterStoryDate: storyDate } });
}
const current = async () => (await DB.getStoryTheaters()).find(item => item.id === entry.id)!;
const rows = async () => DB.getMessagesByCharId(thread, true);
async function generate() {
    const updated = await prepareStoryArchiveReview(entry.id, api, entry.archiveMode ?? 'auto');
    return updated!.pendingArchiveReview!;
}

beforeEach(async () => {
    entry = { ...createStoryTheaterDraft(), id: 'review-' + (++sequence), archiveReviewEnabled: true, archiveMode: 'manual' };
    thread = storyTheaterThreadId(entry.id);
    await DB.saveStoryTheater(entry);
    await addFloor('user', '玉在哪里？', '永宁三年');
    await addFloor('assistant', '师兄将玉交还给她');
    vi.stubGlobal('fetch', request);
    request.mockReset().mockImplementation(async () => completion(JSON.stringify(proposal)));
    vi.mocked(getEmbeddings).mockReset().mockImplementation(async texts => texts.map(() => Float32Array.of(0.5, 0.5)));
});
afterEach(() => vi.unstubAllGlobals());

describe('虚构分支归档前确认', () => {
    it('手动选区只校对并标记选中楼层，保留后续正文', async () => {
        const [first,last] = await rows();
        await addFloor('user','后续输入'); await addFloor('assistant','后续正文');
        const updated = await prepareStoryArchiveReview(entry.id, api, 'manual', {first:first.id,last:last.id,count:2});
        const draft = updated!.pendingArchiveReview!;
        expect(draft.messageCount).toBe(2);
        expect(request.mock.calls[0][1].body).not.toContain('后续正文');
        await confirmStoryArchiveReview(entry.id,draft.id,draft.revision,draft.items);
        expect((await rows()).filter(row => !row.metadata?.theaterArchived).map(row => row.content)).toEqual(['后续输入','后续正文']);
    });

    it('accepts a complete line-based event list with unescaped quotes and preserves dates and order', async () => {
        request.mockResolvedValueOnce(completion('【事件清单开始】\n永宁三年｜师兄说"还给你"，把玉佩交还给她。\n未注明｜两人约好再见｜但尚未定时间。\n【事件清单结束】'));
        const draft = await generate();
        expect(draft.items.map(({storyDate,content}) => ({storyDate,content}))).toEqual([
            {storyDate:'永宁三年',content:'师兄说"还给你"，把玉佩交还给她。'},
            {storyDate:'',content:'两人约好再见｜但尚未定时间。'},
        ]);
        const prompt = JSON.parse(request.mock.calls[0][1].body).messages[0].content;
        expect(prompt).toContain('【事件清单结束】');
        expect(prompt).toContain('不输出 JSON');
        expect(request).toHaveBeenCalledTimes(1);
        expect((await rows()).every(row => !row.metadata?.theaterArchived)).toBe(true);
    });
    it('rejects a list without an end marker, malformed rows, or explicit length cutoff when unattended sharing is enabled', async () => {
        entry = {...entry, archiveReviewEnabled:false, autoShareStoryMemory:true, characterIds:['actor']};
        await DB.saveStoryTheater(entry);
        const start = '【事件清单开始】\n永宁三年｜师兄还玉。';
        request.mockResolvedValueOnce(completion(start))
            .mockResolvedValueOnce(completion(start+'\n坏行\n【事件清单结束】'))
            .mockResolvedValueOnce(completion(start+'\n【事件清单结束】','length'));
        await expect(generate()).rejects.toThrow('结束状态 stop');
        await expect(generate()).rejects.toThrow('完整');
        await expect(generate()).rejects.toThrow('上限');
        expect((await current()).pendingArchiveReview).toBeUndefined();
        expect((await rows()).every(row => !row.metadata?.theaterArchived)).toBe(true);
        expect(request).toHaveBeenCalledTimes(3);
    });
    it('keeps normal-stop malformed prose in a review-only draft, without guessing dates or making a paid retry', async () => {
        entry = {...entry, autoShareStoryMemory:true, characterIds:['actor']};
        await DB.saveStoryTheater(entry);
        const raw = '师兄还了玉佩。\n随后两人约定第二天再见，但尚未确定地点。';
        request.mockResolvedValueOnce(completion(raw));
        const draft = await generate();
        expect(draft.unverifiedBatchCount).toBe(1);
        expect(draft.items).toEqual([expect.objectContaining({content:raw,storyDate:''})]);
        expect(request).toHaveBeenCalledTimes(1);
        expect((await rows()).every(row => !row.metadata?.theaterArchived)).toBe(true);
        await expect(confirmStoryArchiveReview(entry.id,draft.id,draft.revision,draft.items)).rejects.toThrow('核对');
        const saved = await confirmStoryArchiveReview(entry.id,draft.id,draft.revision,draft.items,undefined,undefined,true);
        expect(saved.archives[0].reviewItems?.[0].storyDate).toBe('');
    });
    it('recovers explicit dated lines lacking a marker, but requires acknowledgement and retains that warning in backups', async () => {
        const first = (await rows())[0];
        await DB.updateMessageMetadata(first.id, meta => ({...meta, theaterStoryDate:'2025-02-03 19:30'}));
        entry = {...entry, autoShareStoryMemory:true, characterIds:['actor']};
        await DB.saveStoryTheater(entry);
        request.mockResolvedValueOnce(completion('1. 2025-02-03 19:30｜师兄还玉。\n2. 未注明|两人约好再见。'));
        const draft = await generate();
        expect(draft.unverifiedBatchCount).toBe(1);
        expect(draft.items.map(({storyDate,content})=>({storyDate,content}))).toEqual([{storyDate:'2025-02-03',content:'19:30，师兄还玉。'},{storyDate:'',content:'两人约好再见。'}]);
        const zip = new JSZip();
        const manifest = await writeV2Backup(zip as any,{storyTheaters:[await current()]},{mode:'full'});
        const restored = (await assembleV2Backup(await JSZip.loadAsync(await zip.generateAsync({type:'uint8array'})) as any,manifest)).storyTheaters![0];
        expect(restored.pendingArchiveReview?.unverifiedBatchCount).toBe(1);
        expect((await rows()).every(row => !row.metadata?.theaterArchived)).toBe(true);
        expect(request).toHaveBeenCalledTimes(1);
    });
    it('uses the complete line protocol for automatic event boxes with review and daily-memory sharing both enabled', async () => {
        entry = {...entry, archiveMode:'auto', archiveAfter:4, archiveKeepRecent:2, autoShareStoryMemory:true, characterIds:['actor']};
        await DB.saveStoryTheater(entry);
        const first = (await rows())[0];
        await DB.updateMessageMetadata(first.id, meta => ({...meta, theaterStoryDate:'2025-02-03 19:30'}));
        await addFloor('user','明天再来');
        await addFloor('assistant','师兄点头');
        request.mockResolvedValueOnce(completion('【事件清单开始】\n2025-02-03｜19:30，师兄将玉佩还给她。\n【事件清单结束】'));
        const draft = await generate();
        expect(draft.autoShareRecipientId).toBe('actor');
        expect(draft.items[0]).toMatchObject({storyDate:'2025-02-03',content:'19:30，师兄将玉佩还给她。'});
        expect(draft.messageCount).toBe(2);
        expect((await rows()).every(row => !row.metadata?.theaterArchived)).toBe(true);
        expect(request).toHaveBeenCalledTimes(1);
    });
    it('validates every long-story batch before saving a single review draft or archive flag', async () => {
        await addFloor('user', '第二次推进');
        await addFloor('assistant', '乙'.repeat(25000));
        request.mockResolvedValueOnce(completion('【事件清单开始】\n永宁三年｜师兄还玉。\n【事件清单结束】')).mockResolvedValueOnce(completion('[{"storyDate":"永宁三年","content":"未完成','length'));
        await expect(generate()).rejects.toThrow('第 2/2 批失败');
        expect((await current()).pendingArchiveReview).toBeUndefined();
        expect((await rows()).every(row => !row.metadata?.theaterArchived)).toBe(true);
        expect(request).toHaveBeenCalledTimes(2);
        request.mockReset().mockResolvedValueOnce(completion(JSON.stringify(proposal))).mockResolvedValueOnce(completion(JSON.stringify([{ storyDate: '', content: '后续事件' }])));
        const draft = await generate();
        expect(draft.items.map(row => row.content)).toEqual(['师兄还玉。', '后续事件']);
        expect((await rows()).every(row => !row.metadata?.theaterArchived)).toBe(true);
        expect(request).toHaveBeenCalledTimes(2);
    });
    it('reads the current saved API selection and output budget for review extraction', async () => {
        await DB.saveStoryTheater({...entry, archiveUseMemoryApi: true, archiveMaxTokens: 8192});
        const secondary = {...api, model: 'secondary'};
        const result = await prepareStoryArchiveReview(entry.id, fresh => fresh.archiveUseMemoryApi ? secondary : api, 'manual');
        expect(result?.pendingArchiveReview?.items).toHaveLength(1);
        expect(JSON.parse(request.mock.calls[0][1].body)).toMatchObject({ model: 'secondary', max_tokens: 8192 });
        expect(request).toHaveBeenCalledTimes(1);
    });
    it('自动共享复用归档草稿，按场景日期分开，为接收角色留回执位置且保留真实时间', async () => {
        entry = {...entry, archiveReviewEnabled:false, autoShareStoryMemory:true, characterIds:['actor']};
        await DB.saveStoryTheater(entry);
        await addFloor('assistant','<scene_header><time>2025年2月3日 · 星期一 · 23:40</time></scene_header>见面');
        await addFloor('assistant','<scene_header><time>2025年2月4日 · 星期二 · 00:20</time></scene_header>归家');
        request.mockResolvedValueOnce(completion('【事件清单开始】\n2025-02-03｜见面\n2025-02-04｜归家\n2025-03-01｜日期未确认\n【事件清单结束】'));
        const draft = await generate();
        expect(draft.autoShareRecipientId).toBe('actor');
        expect(draft.items.map(item=>item.storyDate)).toEqual(['2025-02-03','2025-02-04','']);
        const saved=await confirmStoryArchiveReview(entry.id,draft.id,draft.revision,draft.items);
        expect(saved.archives[0].autoShareRecipientId).toBe('actor');
        expect((await rows()).every(row=>row.timestamp===99&&row.metadata?.theaterAutoShareQueued)).toBe(true);
        await unpackLatestStoryArchive(entry.id,draft.id);
        const restored=await generate();
        expect(restored.autoShareRecipientId).toBeUndefined();
        expect((await confirmStoryArchiveReview(entry.id,restored.id,restored.revision,restored.items)).archives[0].autoShareRecipientId).toBeUndefined();
    });
    it('只生成一次草稿；保留未完成编辑，按校对后的独立事件和故事日期归档', async () => {
        const draft = await generate();
        expect(JSON.parse(request.mock.calls[0][1].body).messages[1].content).toContain('剧情时间：永宁三年');
        expect(request.mock.calls[0][1].__sullyMeta).toMatchObject({ appId: 'date', purpose: '提取剧情归档草稿' });
        expect(await generate()).toEqual(draft);
        expect(request).toHaveBeenCalledTimes(1);
        expect((await rows()).every(row => !row.metadata?.theaterArchived)).toBe(true);
        expect(getEmbeddings).not.toHaveBeenCalled();
        const blank = await saveStoryArchiveReview(entry.id, draft.id, 0, []);
        expect(blank.pendingArchiveReview?.revision).toBe(1);
        expect((await saveStoryTheaterPreservingArchives(entry)).pendingArchiveReview?.items).toEqual([]);
        await expect(confirmStoryArchiveReview(entry.id, draft.id, 1, [])).rejects.toThrow('至少一条');
        await expect(confirmStoryArchiveReview(entry.id, draft.id, 0, draft.items)).rejects.toThrow('草稿已变更');
        await addFloor('user', '归档等待期间的下一幕');
        const items = [{ ...draft.items[0], storyDate: '登基前夜', content: '他归还玉佩。' }, { id: 'split', storyDate: '', content: '梦醒。' }];
        const saved = await confirmStoryArchiveReview(entry.id, draft.id, 1, items);
        expect(saved.archives[0]).toMatchObject({ reviewItems: items, summary: '【登基前夜】他归还玉佩。\n\n梦醒。', messageCount: 2 });
        expect(saved.pendingArchiveReview).toBeUndefined();
        expect((await rows()).map(row => !!row.metadata?.theaterArchived)).toEqual([true, true, false]);
        expect((await confirmStoryArchiveReview(entry.id, draft.id, 1, items)).archives).toHaveLength(1);
        await expect(confirmStoryArchiveReview(entry.id, draft.id, 1, draft.items)).rejects.toThrow('本页修改未写入');
    });
    it('按自动水位准备向量草稿。拒绝旧归档旁路；向量失败保留草稿，重试成功才提交', async () => {
        entry = { ...entry, archiveMode: 'auto', archiveStrategy: 'vector', archiveAfter: 3, archiveKeepRecent: 1 };
        await DB.saveStoryTheater(entry);
        expect(await prepareStoryArchiveReview(entry.id, api, 'auto')).toBeNull();
        await addFloor('user', '之后');
        const draft = await generate(), edited = [{ ...draft.items[0], storyDate: '第三次循环', content: '退还的是一枚戒指。' }];
        expect(await runStoryAutoArchive(entry.id, () => { throw new Error('old callback called'); })).toBeNull();
        await expect(archiveStoryManually({ ...entry, archiveReviewEnabled: false }, api)).rejects.toThrow('草稿');
        vi.mocked(getEmbeddings).mockRejectedValueOnce(new Error('embedding offline'));
        await expect(confirmStoryArchiveReview(entry.id, draft.id, 0, edited, embedding)).rejects.toThrow('embedding offline');
        expect((await current()).pendingArchiveReview).toEqual(draft);
        expect(await MemoryNodeDB.getByCharId(thread)).toEqual([]);
        expect((await rows()).every(row => !row.metadata?.theaterArchived)).toBe(true);
        const saved = await confirmStoryArchiveReview(entry.id, draft.id, 0, edited, embedding);
        const [node] = await MemoryNodeDB.getByCharId(thread);
        expect(node.content).toBe('剧情时间：第三次循环\n退还的是一枚戒指。');
        expect(saved.archives[0]).toMatchObject({ reviewedVector: true, memoryNodeIds: [node.id], strategy: 'vector' });
        expect(saved.archives[0].reviewItems).toBeUndefined();
        expect(saved.archives[0].summary).toBeUndefined();
        expect((await MemoryVectorDB.getByMemoryId(node.id))?.charId).toBe(thread);
        expect((await rows()).map(row => !!row.metadata?.theaterArchived)).toEqual([true, true, false]);
        expect(await MemoryNodeDB.getByCharId(entry.id)).toEqual([]);
        expect((await confirmStoryArchiveReview(entry.id, draft.id, 0, edited, embedding)).archives).toHaveLength(1);
        await expect(confirmStoryArchiveReview(entry.id, draft.id, 0, draft.items, embedding)).rejects.toThrow('本页修改未写入');
        expect(getEmbeddings).toHaveBeenCalledTimes(2);
        const timeline = async () => storyVectorTimelineItems(saved.archives[0], new Map((await listStoryVectorMemories(entry.id)).map(n => [n.id, n])));
        expect(await timeline()).toEqual([{ ...edited[0], id: node.id }]);
        await updateStoryVectorMemory(entry.id, node.id, '剧情时间：第四次循环\n现在是玉璧。', embedding);
        expect(await timeline()).toEqual([{ id: node.id, storyDate: '第四次循环', content: '现在是玉璧。' }]);
        await deleteStoryVectorMemory(entry.id, node.id);
        expect(await timeline()).toEqual([]);
    });
    it('自动向量校对到达阈值后提示提取配置，保留原文供修正后重试', async () => {
        entry = { ...entry, archiveMode: 'auto', archiveStrategy: 'vector', archiveAfter: 3, archiveKeepRecent: 1 };
        await DB.saveStoryTheater(entry);
        const missing = { ...api, model: ' ' };
        expect(await prepareStoryArchiveReview(entry.id, missing, 'auto')).toBeNull();
        await addFloor('user', '新一幕');
        await expect(prepareStoryArchiveReview(entry.id, missing, 'auto')).rejects.toThrow('提取用的副 API');
        expect(request).not.toHaveBeenCalled();
        expect((await rows()).every(row => !row.metadata?.theaterArchived)).toBe(true);
        expect((await generate()).items[0].content).toBe(proposal[0].content);
    });
    it('确认前验证冻结的原文和故事日期，仍允许丢弃过期草稿', async () => {
        const draft = await generate();
        await DB.updateMessageMetadata(draft.fromMessageId, meta => ({ ...meta, theaterStoryDate: '改为第二天' }));
        await expect(confirmStoryArchiveReview(entry.id, draft.id, 0, draft.items)).rejects.toThrow('原文已变更');
        expect((await current()).pendingArchiveReview).toEqual(draft);
        await discardStoryArchiveReview(entry.id, draft.id, 0);
        expect((await current()).pendingArchiveReview).toBeUndefined();
        expect((await rows()).every(row => !row.metadata?.theaterArchived)).toBe(true);
    });
    it('采用批次之前最近的时间标记，校验期间日期变更后不覆盖', async () => {
        const [preceding] = await rows();
        await DB.updateMessageMetadata(preceding.id, meta => ({ ...meta, theaterArchived: true }));
        const draft = await generate();
        expect(JSON.parse(request.mock.calls[0][1].body).messages[1].content).toContain('最近的剧情时间标记：永宁三年');
        const later = await addFloor('assistant', '未来的另一幕', '一百年后');
        expect(later).toBeGreaterThan(draft.toMessageId);
        await DB.updateMessageMetadata(preceding.id, meta => ({ ...meta, theaterStoryDate: '第二条时间线的元年' }));
        await expect(confirmStoryArchiveReview(entry.id, draft.id, draft.revision, draft.items)).rejects.toThrow('原文已变更');
        expect((await current()).archives).toEqual([]);
    });
    it('带草稿和原文的 ZIP 还原后仍可继续校对，不重复调用提取模型', async () => {
        entry = { ...entry, branch: { rootId: 'root', parentId: 'parent', forkFloor: 0, name: '梦境', storyDate: '梦醒前三日' } };
        await DB.saveStoryTheater(entry);
        const draft = await generate();
        expect(JSON.parse(request.mock.calls[0][1].body).messages[1].content).toContain('最近的剧情时间标记：梦醒前三日');
        const zip = new JSZip();
        const manifest = await writeV2Backup(zip as any, { storyTheaters: [await current()], messages: await rows() }, { mode: 'full' });
        const loaded = await JSZip.loadAsync(await zip.generateAsync({ type: 'uint8array' }));
        const backup = await assembleV2Backup(loaded as any, manifest);
        await DB.saveStoryTheater(backup.storyTheaters![0]);
        expect(backup.messages).toEqual(await rows());
        expect(await generate()).toEqual(draft);
        const saved = await confirmStoryArchiveReview(entry.id, draft.id, draft.revision, draft.items);
        expect(saved.archives[0].reviewItems).toEqual(draft.items);
        expect(request).toHaveBeenCalledTimes(1);
    });
    it('请求期间编辑或删除来源，整个草稿事务不落库', async () => {
        const source = (await rows())[0];
        request.mockImplementationOnce(async () => {
            await DB.updateMessage(source.id, '正文被更新');
            return completion(JSON.stringify(proposal));
        });
        await expect(generate()).rejects.toThrow('原文已变更');
        expect((await current()).pendingArchiveReview).toBeUndefined();
    });
    it('向量等待期间另一窗口改稿，来源与向量保持未归档', async () => {
        entry = { ...entry, archiveMode: 'auto', archiveStrategy: 'vector', archiveAfter: 3, archiveKeepRecent: 1 };
        await DB.saveStoryTheater(entry);
        await addFloor('user', '新一幕');
        const draft = await generate();
        vi.mocked(getEmbeddings).mockImplementationOnce(async () => {
            await saveStoryArchiveReview(entry.id, draft.id, 0, []);
            return [Float32Array.of(0.5, 0.5)];
        });
        await expect(confirmStoryArchiveReview(entry.id, draft.id, 0, draft.items, embedding)).rejects.toThrow('草稿已变更');
        expect(await MemoryNodeDB.getByCharId(thread)).toEqual([]);
        expect(await MemoryVectorDB.getAllByCharId(thread)).toEqual([]);
        expect((await current()).archives).toEqual([]);
        expect((await current()).pendingArchiveReview?.revision).toBe(1);
        expect((await rows()).every(row => !row.metadata?.theaterArchived)).toBe(true);
    });
    it('拒绝截断、空结果和真实时间陪伴，不隐藏原文', async () => {
        request.mockResolvedValueOnce(completion(JSON.stringify(proposal), 'length')).mockResolvedValueOnce(completion('[]'));
        await expect(generate()).rejects.toThrow('上限');
        await expect(generate()).rejects.toThrow('完整');
        expect((await current()).pendingArchiveReview).toBeUndefined();
        await DB.saveStoryTheater({ ...entry, writesToCharacterMemory: true });
        await expect(generate()).rejects.toThrow('只能校对');
        expect(request).toHaveBeenCalledTimes(2);
    });
});
