import { pendingFloorOptions, type ManualRange } from '../../../utils/storyExtras';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, DownloadSimple, LockSimple, UploadSimple, UserCircle } from '@phosphor-icons/react';
import { DB } from '../../../utils/db';
import { storySummaryBoxes } from '../../../utils/storySummaryBoxes';
import { autoShareRecipient, shouldInjectStorySceneHeader } from '../../../utils/storyMemoryDates';
import Switch from '../../os/Switch';
import { DEFAULT_STORY_ARCHIVE_MAX_TOKENS, resolveStoryArchiveMaxTokens, storyTheaterThreadId } from '../../../utils/storyTheater';
import TokenImg from '../../os/TokenImg';
import type { CharacterProfile, StoryTheaterEntry, StoryTheaterMask, StoryTheaterPreset, UserProfile } from '../../../types';
import { dedupeTheaterWorldbooks, downloadStoryPreset, estimateStoryTokens, getPresetPromptStats, resolveStoryPresetDocument, resolveStoryTheaterMask, hasStoryTheaterParticipant } from '../../../utils/storyTheater';

interface Props {
    initial: StoryTheaterEntry;
    characters: CharacterProfile[];
    user: UserProfile;
    masks: StoryTheaterMask[];
    maskLocked: boolean;
    modeLocked?: boolean;
    presets: StoryTheaterPreset[];
    onCancel: () => void;
    onPreviewRange: (entry: StoryTheaterEntry, range: ManualRange) => Promise<string>;
    onManualArchive: (entry: StoryTheaterEntry, range?: ManualRange) => Promise<StoryTheaterEntry>;
    onSave: (entry: StoryTheaterEntry) => Promise<void> | void;
    onImportPreset: (file: File) => Promise<StoryTheaterPreset | null>;
    onEditPreset: (preset: StoryTheaterPreset, draft: StoryTheaterEntry) => void;
    onOpenMaskBox: (draft: StoryTheaterEntry) => void;
}

const Toggle: React.FC<{ value: boolean; onChange: (value: boolean) => void; label?: string }> = ({ value, onChange, label }) => <button type='button' aria-label={label} aria-pressed={value} onClick={() => onChange(!value)} className={`w-11 h-6 shrink-0 rounded-full p-1 transition-colors ${value ? 'bg-violet-600' : 'bg-slate-200'}`}><span className={`block w-4 h-4 rounded-full bg-white transition-transform ${value ? 'translate-x-5' : ''}`} /></button>;

const StoryTheaterEditor: React.FC<Props> = ({ initial, characters, user, masks, maskLocked, modeLocked, presets, onCancel, onSave, onPreviewRange, onManualArchive, onImportPreset, onEditPreset, onOpenMaskBox }) => {
    const [draft, setDraft] = useState<StoryTheaterEntry>({ ...initial });
    const [saving, setSaving] = useState(false);
    const [summarizing, setSummarizing] = useState(false);
    const summaryLock = useRef(false);
    const [summaryError, setSummaryError] = useState('');
    const [floors, setFloors] = useState<ReturnType<typeof pendingFloorOptions> | null>(null);
    const [keep, setKeep] = useState('');
    const [start, setStart] = useState(1);
    const [end, setEnd] = useState(0);
    const [preview, setPreview] = useState('');
    const [reload, setReload] = useState(0);
    const pendingLayers = floors?.length ?? null;
    const previewOnly = start > 1;
    const valid = !!floors && Number.isInteger(start) && Number.isInteger(end) && start >= 1 && end >= start && !!floors[end - 1]?.reply;
    useEffect(() => {
        let cancelled = false;
        setFloors(null);
        void DB.getMessagesByCharId(storyTheaterThreadId(initial.id), true).then(rows => {
            if (cancelled) return;
            const options = pendingFloorOptions(initial, rows.filter(row => !row.groupId && row.metadata?.source === 'story_theater').sort((a,b) => a.id - b.id));
            setKeep(''); setFloors(options); setStart(1); setEnd(options.length);
        }).catch(error => {
            console.warn('[StoryTheater] 读取手动总结范围失败', error);
            if (!cancelled) setSummaryError('剧情读取失败，请重新打开');
        });
        return () => { cancelled = true; };
    }, [initial.id, initial.updatedAt, reload]);
    const selectRange = (first: number, last: number) => {
        setKeep(''); setStart(first); setEnd(last); setPreview(''); setSummaryError('');
    };
    const selectThrough = (limit: number) => {
        while (limit > 0 && !floors?.[limit - 1]?.reply) limit--;
        selectRange(1, limit);
    };
    const summarize = async () => {
        if (summaryLock.current || saving || !valid || !floors || draft.pendingArchiveReview) return;
        summaryLock.current = true; setSummarizing(true); setSummaryError('');
        const range = {first: floors[start - 1].id, last: floors[end - 1].id, count: end - start + 1};
        try {
            if (previewOnly) setPreview(await onPreviewRange(draft, range));
            else {
                setDraft(await onManualArchive(draft, range));
                setReload(value => value + 1);
            }
        } catch (error) {
            console.warn('[StoryTheater] 手动总结失败', error);
            setSummaryError(error instanceof Error ? error.message : '总结失败，原文已保留');
        } finally { summaryLock.current = false; setSummarizing(false); }
    };
    const fileInput = useRef<HTMLInputElement>(null);
    const titleInput = useRef<HTMLInputElement>(null);
    const actors = useMemo(() => characters.filter(char => draft.characterIds.includes(char.id)), [characters, draft.characterIds]);
    const resolvedMask = useMemo(() => resolveStoryTheaterMask(draft.mask, user, characters, masks), [characters, draft.mask, masks, user]);
    const memoryParticipants = useMemo(() => {
        const participantIds = new Set(draft.characterIds);
        if (draft.mask?.type === 'character') participantIds.add(draft.mask.id);
        return characters.filter(char => participantIds.has(char.id));
    }, [characters, draft.characterIds, draft.mask]);
    const books = useMemo(() => dedupeTheaterWorldbooks(memoryParticipants), [memoryParticipants]);
    const canStart = hasStoryTheaterParticipant(draft, characters);
    const preset = presets.find(item => item.id === draft.presetId) || presets[0] || null;
    const effectivePreset = preset ? { ...preset, document: resolveStoryPresetDocument(preset, draft.presetOverride) } : null;
    const presetStats = getPresetPromptStats(effectivePreset);

    const update = <K extends keyof StoryTheaterEntry>(key: K, value: StoryTheaterEntry[K]) => setDraft(current => ({ ...current, [key]: value, updatedAt: Date.now() }));
    const toggleCharacter = (char: CharacterProfile) => setDraft(current => {
        const adding = !current.characterIds.includes(char.id);
        const characterIds = adding ? [...current.characterIds, char.id] : current.characterIds.filter(id => id !== char.id);
        const remaining = characters.filter(item => characterIds.includes(item.id) || (current.mask?.type === 'character' && current.mask.id === item.id));
        const validBooks = new Set(dedupeTheaterWorldbooks(remaining).map(book => book.id));
        return {
            ...current,
            characterIds,
            selectedWorldbookIds: adding ? Array.from(new Set([...current.selectedWorldbookIds, ...(char.mountedWorldbooks || []).map(book => book.id)])) : current.selectedWorldbookIds.filter(id => validBooks.has(id)),
            characterContextLimits: { ...current.characterContextLimits, ...(adding && !current.characterContextLimits[char.id] ? { [char.id]: 100 } : {}) },
            updatedAt: Date.now(),
        };
    });
    const tokenPreview = useMemo(() => {
        const actorText = [resolvedMask.name, resolvedMask.description, resolvedMask.coreInstruction, resolvedMask.worldview, ...actors.map(char => [char.name, char.systemPrompt, char.worldview, draft.carryCharacterMemory ? JSON.stringify(char.memories || []) : ''].join('\n'))].join('\n');
        const bookText = books.filter(book => draft.selectedWorldbookIds.includes(book.id)).map(book => book.content).join('\n');
        const presetText = effectivePreset ? effectivePreset.document.prompts.filter(prompt => prompt.enabled).map(prompt => prompt.content).join('\n') : '';
        const archiveText = storySummaryBoxes(draft.archives).map(box => box.summary).join('\n');
        return { actor: estimateStoryTokens(actorText), book: estimateStoryTokens(bookText), preset: estimateStoryTokens(presetText), archive: estimateStoryTokens(archiveText) };
    }, [actors, books, draft, effectivePreset, resolvedMask]);
    const save = async () => {
        if (summaryLock.current || saving || !draft.title.trim() || !canStart) return;
        setSaving(true);
        const archiveAfter = Math.max(2, Math.min(200, Number(draft.archiveAfter) || 40));
        const archiveKeepRecent = Math.max(1, Math.min(archiveAfter - 1, Number(draft.archiveKeepRecent) || 5));
        try { await onSave({ ...draft, title: draft.title.trim(), premise: draft.premise.trim(), carryCharacterMemory: draft.writesToCharacterMemory || draft.carryCharacterMemory, archiveAfter, archiveKeepRecent, presetId: preset?.id || presets[0]?.id, presetOverride: draft.presetOverride ?? (preset?.builtIn ? preset.document : undefined), updatedAt: Date.now() }); }
        finally { setSaving(false); }
    };

    return <div className='h-full w-full flex flex-col bg-stone-100 text-slate-800'>
        <header className='story-safe-header shrink-0 border-b border-slate-200'>
            <div className='h-16 px-4 flex items-center gap-3'>
                <button disabled={summarizing} onClick={onCancel} className='w-9 h-9 rounded-full grid place-items-center'><ArrowLeft size={20} /></button>
                <div><div className='text-[9px] tracking-[.24em] uppercase font-bold text-violet-500'>Story setup</div><div className='font-semibold'>{initial.title ? '调整剧情沙盒' : '新增剧情'}</div></div>
                <button onClick={save} disabled={saving || summarizing || !draft.title.trim() || !canStart} className='ml-auto h-9 px-4 rounded-full bg-slate-900 text-white text-xs font-bold disabled:opacity-30'>{saving ? '保存中' : '保存并进入'}</button>
            </div>
        </header>
        <main className='story-page-scroll flex-1 overflow-y-auto px-5 py-6 pb-28'><fieldset disabled={summarizing} className='min-w-0 max-w-2xl mx-auto space-y-8'>
            <section>
                <div className='text-[9px] tracking-[.22em] uppercase font-bold text-violet-500'>01 / Story</div>
                <label className='block mt-2'><span className='text-[10px] font-bold text-slate-500'>标题 · 必填</span><input ref={titleInput} value={draft.title} onChange={event => update('title', event.target.value)} placeholder='剧情名称' className='mt-1 w-full bg-transparent text-3xl font-serif font-semibold outline-none placeholder:text-slate-300' /></label>
                <label className='block mt-5'><span className='text-[10px] font-bold text-slate-500'>剧情介绍 · 可选</span><textarea value={draft.premise} onChange={event => update('premise', event.target.value)} placeholder='不填写也能直接开场；也可以写地点、冲突或必须守住的设定……' className='mt-2 w-full min-h-28 p-4 rounded-2xl bg-white border border-slate-200 text-sm leading-7 resize-y outline-none' /></label>
                <div className='mt-5'><div className='text-[10px] font-bold text-slate-500'>谁先落笔</div><div className='mt-2 grid grid-cols-2 p-1 rounded-xl bg-slate-200'><button disabled={maskLocked} onClick={() => update('openingMode', 'user')} className={`py-2.5 rounded-lg text-[11px] font-bold disabled:opacity-60 ${(draft.openingMode || 'user') === 'user' ? 'bg-white shadow-sm text-violet-700' : 'text-slate-500'}`}>我先写</button><button disabled={maskLocked} onClick={() => update('openingMode', 'assistant')} className={`py-2.5 rounded-lg text-[11px] font-bold disabled:opacity-60 ${draft.openingMode === 'assistant' ? 'bg-white shadow-sm text-violet-700' : 'text-slate-500'}`}>故事先写</button></div><p className='mt-2 text-[10px] text-slate-400'>{draft.openingMode === 'assistant' ? '进入后可直接让故事根据标题与介绍写出第一幕。' : '进入后由你用当前身份写下第一句话。'}</p></div>
            </section>
            <section className='pt-6 border-t border-slate-200'>
                <div className='text-[9px] tracking-[.22em] uppercase font-bold text-violet-500'>02 / Cast</div><h2 className='mt-1 text-lg font-semibold'>让谁参与</h2>
                <p className='text-[11px] text-slate-500'>先决定你是谁，再一次选好这段剧情里的角色。你选择的身份只由你控制，不会自行行动。选已有角色作身份时，可不加其他人，直接开始个人线。</p>
                <button disabled={maskLocked || draft.writesToCharacterMemory} onClick={() => onOpenMaskBox(draft)} className='mt-4 w-full p-4 rounded-2xl bg-slate-900 text-white flex items-center gap-3 text-left disabled:cursor-not-allowed'>
                    {resolvedMask.avatar ? <TokenImg value={resolvedMask.avatar} alt='' className='w-11 h-11 rounded-full object-cover' /> : <span className='w-11 h-11 rounded-full bg-white/10 grid place-items-center'><UserCircle size={24} /></span>}
                    <span className='min-w-0 flex-1'><span className='block text-[9px] uppercase tracking-[.18em] text-violet-200'>你</span><strong className='block mt-1 text-sm truncate'>{resolvedMask.selection.type === 'user' ? '本人' : resolvedMask.name}</strong><span className='block mt-1 text-[9px] text-slate-300 truncate'>{resolvedMask.selection.type === 'user' ? '以真实的自己进入剧场' : resolvedMask.selection.type === 'character' ? '扮演已有角色' : '扮演原创人物'}</span></span>
                    <span className='text-[10px] font-bold text-violet-200'>{draft.writesToCharacterMemory ? <span className='inline-flex items-center gap-1'><LockSimple size={13} />真实身份</span> : maskLocked ? <span className='inline-flex items-center gap-1'><LockSimple size={13} />剧情中锁定</span> : '面具箱'}</span>
                </button>
                {(maskLocked || draft.writesToCharacterMemory) && <p className='mt-2 text-[10px] leading-5 text-slate-500'>{draft.writesToCharacterMemory ? '真实时间陪伴只能使用真实的你，不能扮演已有角色或原创人物。' : '第一段内容发出后，当前身份会锁定，避免中途更换导致人物记忆与叙事视角错位。'}</p>}
                <div className='mt-4 grid grid-cols-2 gap-2.5'>{characters.map(char => { const selected = draft.characterIds.includes(char.id); const isMask = draft.mask?.type === 'character' && draft.mask.id === char.id; return <button key={char.id} disabled={isMask} onClick={() => toggleCharacter(char)} className={`flex items-center gap-3 p-3 rounded-2xl border text-left disabled:opacity-45 ${selected ? 'bg-violet-50 border-violet-300' : 'bg-white border-slate-200'}`}><TokenImg value={char.avatar} alt='' className='w-10 h-10 rounded-full object-cover' /><span className='min-w-0 flex-1'><span className='block text-sm font-semibold truncate'>{char.name}</span>{isMask && <span className='block text-[9px] text-violet-500'>当前由你扮演</span>}</span><span className={`w-4 h-4 rounded-full border-2 ${selected ? 'bg-violet-600 border-violet-600' : 'border-slate-300'}`} /></button>; })}</div>
            </section>
            <section className='pt-6 border-t border-slate-200'>
                <div className='text-[9px] tracking-[.22em] uppercase font-bold text-violet-500'>03 / Memory</div><h2 className='mt-1 text-lg font-semibold'>这段故事是真的吗</h2>
                <div className='mt-4 grid grid-cols-2 p-1 rounded-xl bg-slate-200'><button disabled={maskLocked || modeLocked} onClick={() => setDraft(current => ({ ...current, mask: { type: 'user' }, writesToCharacterMemory: true, carryCharacterMemory: true, updatedAt: Date.now() }))} className={`py-3 rounded-lg text-[11px] font-bold disabled:opacity-35 ${draft.writesToCharacterMemory ? 'bg-white shadow-sm text-violet-700' : 'text-slate-500'}`}>真实时间陪伴</button><button disabled={maskLocked || modeLocked} onClick={() => setDraft(current => ({ ...current, writesToCharacterMemory: false, carryCharacterMemory: false, updatedAt: Date.now() }))} className={`py-3 rounded-lg text-[11px] font-bold disabled:opacity-35 ${!draft.writesToCharacterMemory ? 'bg-white shadow-sm text-violet-700' : 'text-slate-500'}`}>虚构剧场</button></div>
                {(maskLocked || modeLocked) && <p className='mt-2 text-[10px] text-slate-400'>已有楼层或分支的剧情会固定真实/虚构模式；虚构剧场的记忆输入仍可单独调整。</p>}
                {draft.writesToCharacterMemory ? <div className='mt-5 p-4 rounded-2xl bg-amber-50 border border-amber-200'>
                    <div className='text-xs font-bold text-amber-800'>记忆输入与输出都会开启</div>
                    <p className='mt-1 text-[10px] leading-5 text-amber-700'>会读取角色既有记忆；你写的内容与故事正文也会分别进入每位角色的正常记忆，作为你们的共同经历。</p>
                    <p className='mt-2 text-[10px] leading-5 text-amber-700'>跟随真实时间：你的输入和角色回复会按各自实际发送的时间记录，无需设置日期。正文中的虚构日期不会改变聊天记录的时间与顺序；如果不希望故事成为共同记忆，请在开始前选择「虚构剧场」。</p>
                    <p className='mt-2 pt-2 border-t border-amber-200 text-[10px] leading-5 font-semibold text-amber-800'>内置真实性保护：角色不能捏造和你的共同记忆，也不能给已有记忆添油加醋。</p>
                </div> : <div className='mt-5 space-y-5'>
                    <div className='py-3 border-y border-slate-200 flex items-center justify-between gap-3'><div><div className='text-sm font-semibold'>自动写入角色的日常记忆</div><p className='mt-1 text-[10px] leading-5 text-slate-500'>{draft.branch || draft.characterIds.length !== 1 || draft.archiveStrategy === 'vector' ? '仅支持单角色主线的事件盒或手动总结。' : '开启后自动补齐剧情时间指令，无需更改预设。新归档事件按剧情日期转化为角色记忆，日期不明确的事件留在事件盒供手动确认；不会写入普通聊天原文。'}</p></div><fieldset disabled={!!draft.branch || draft.characterIds.length !== 1 || draft.archiveStrategy === 'vector' || !!draft.pendingArchiveReview}><Toggle label='自动写入角色的日常记忆' value={!!draft.autoShareStoryMemory && !draft.branch && draft.characterIds.length === 1 && draft.archiveStrategy !== 'vector'} onChange={value => update('autoShareStoryMemory', value)} /></fieldset></div>
                    <div className='flex items-start justify-between gap-5'><div><div className='text-sm font-semibold'>记忆输入</div><p className='mt-1 text-[10px] text-slate-500'>默认关闭；打开后角色会带着既有记忆进入虚构故事。关闭时只读取名字、核心指令和世界观。</p></div><Toggle value={draft.carryCharacterMemory} onChange={value => update('carryCharacterMemory', value)} /></div>
                    {draft.carryCharacterMemory && <div className="flex items-start justify-between gap-5">
                        <div className="min-w-0">
                            <div className="text-sm font-semibold">携带角色记忆日期</div>
                            <p className="mt-1 text-[10px] leading-5 text-slate-500">适合沿用角色经历的剧情。按日期排列宫殿记忆，剧情日期明确时优先带入近期经历和最新汇总，跳过之后的记忆。</p>
                        </div>
                        <Switch aria-label="携带角色记忆日期" checked={!!draft.storyMemoryDates} onChange={value => update('storyMemoryDates', value)} />
                    </div>}
                    {draft.carryCharacterMemory && <div className='space-y-2'>{memoryParticipants.map(char => <label key={char.id} className='flex items-center gap-3 text-xs'><span className='flex-1 truncate'>{char.name}{draft.mask?.type === 'character' && draft.mask.id === char.id ? '（当前身份）' : ''} 最近原文</span><input type='number' min={0} max={500} value={draft.characterContextLimits[char.id] ?? 100} onChange={event => update('characterContextLimits', { ...draft.characterContextLimits, [char.id]: Math.max(0, Math.min(500, Number(event.target.value) || 0)) })} className='w-20 px-3 py-2 rounded-xl bg-white border border-slate-200 text-right' /><span className='text-slate-400'>条</span></label>)}</div>}
                    <div><div className='text-sm font-semibold'>归档方式</div><div className='mt-2 grid grid-cols-3 p-1 rounded-xl bg-slate-200'>
                        {(['summary', 'vector', 'manual'] as const).map(mode => <button key={mode} disabled={summarizing || !!draft.pendingArchiveReview} onClick={() => setDraft(current => ({ ...current, archiveMode: mode === 'manual' ? 'manual' : 'auto', archiveStrategy: mode === 'vector' ? 'vector' : 'summary' }))} className={`py-2 rounded-lg text-[11px] font-bold ${(draft.archiveMode === 'manual' ? mode === 'manual' : mode === draft.archiveStrategy) ? 'bg-white shadow-sm' : 'text-slate-500'}`}>{mode === 'summary' ? '事件盒' : mode === 'vector' ? '独立向量' : '手动总结'}</button>)}
                    </div></div>
                    <div className='grid grid-cols-2 gap-3'>
                        <label className='min-w-0'><span className='block mb-2 text-xs text-slate-500'>事件盒总结 API</span><select disabled={summarizing || saving} value={draft.archiveUseMemoryApi ? 'memory' : 'main'} onChange={event => update('archiveUseMemoryApi', event.target.value === 'memory')} className='w-full px-2 py-2.5 rounded-xl bg-white border border-slate-200 text-xs'><option value='main'>主 API</option><option value='memory'>记忆宫殿副 API</option></select></label>
                        <label><span className='block mb-2 text-xs text-slate-500'>总结最大输出（Token）</span><input disabled={summarizing || saving} type='number' min={1024} max={32000} step={1} value={draft.archiveMaxTokens === 0 ? '' : draft.archiveMaxTokens ?? DEFAULT_STORY_ARCHIVE_MAX_TOKENS} onChange={event => update('archiveMaxTokens', Number(event.target.value))} onBlur={() => update('archiveMaxTokens', resolveStoryArchiveMaxTokens(draft.archiveMaxTokens))} className='w-full px-3 py-2.5 rounded-xl bg-white border border-slate-200 text-sm' /></label>
                    </div>
                    <p className='text-xs leading-5 text-slate-500'>仅影响本剧情的事件盒总结与校对提取，不影响续写。副 API 未配置时使用主 API；独立向量仍使用记忆宫殿配置。输出上限默认 12000，并非每次实际消耗。</p>
                    <div className='flex items-center justify-between gap-4'>
                        <div><div className='text-sm font-semibold'>归档前确认</div><p className='mt-1 text-xs leading-5 text-slate-500'>{draft.pendingArchiveReview ? '请先确认或放弃当前草稿，再更换归档方式。' : '先校对提取的记忆，可修改剧情日期、拆开或增删条目，确认后再用于续写。'}</p></div>
                        <fieldset disabled={!!draft.pendingArchiveReview}><Toggle label='归档前确认' value={!!draft.archiveReviewEnabled} onChange={value => update('archiveReviewEnabled', value)} /></fieldset>
                    </div>
                    {draft.archiveMode === 'manual' ? <div className='space-y-3'>
                        <p className="text-xs text-slate-600">{pendingLayers === null ? '正在读取剧情…' : pendingLayers + ' 层未归档，按未归档顺序从 1 开始计数，输入和回复各算一层。'}</p>
                        {floors && floors.length > 0 && !draft.pendingArchiveReview && <>
                            <div className="flex flex-wrap gap-2 text-xs text-violet-700">
                                <button type="button" className="rounded-lg bg-white px-3 py-2" onClick={() => selectRange(1, floors.length)}>全部</button>
                                <button type="button" className="rounded-lg bg-white px-3 py-2" onClick={() => selectThrough(Math.min(20, floors.length))}>前 20 层</button>
                                <label className="rounded-lg bg-white px-3 py-2">保留最近 <input type="number" min={0} max={floors.length - 1} className="w-12 border-b" placeholder="层数" value={keep} onChange={e => { const value = e.target.value; selectThrough(Math.max(0, Math.min(floors.length, floors.length - Math.floor(Number(value))))); setKeep(value); }} /> 层</label>
                            </div>
                            <div className="grid grid-cols-2 gap-3 text-xs">
                                <label>起始层<input type="number" min={1} max={floors.length} className="block w-full rounded-xl p-3 mt-1" value={start || ''} onChange={e => selectRange(Number(e.target.value), end)} /></label>
                                <label>结束层<input type="number" min={1} max={floors.length} className="block w-full rounded-xl p-3 mt-1" value={end || ''} onChange={e => selectRange(start, Number(e.target.value))} /></label>
                            </div>
                            {floors.some(row => row.date && row.reply) && <select aria-label="总结至剧情时间" className="w-full rounded-xl p-3 text-xs" value="" onChange={e => selectRange(1,Number(e.target.value))}>
                                <option value="" disabled>总结至剧情时间…</option>
                                {floors.map((row,i) => row.reply && row.date && <option key={row.id} value={i+1}>{row.date} · 第 {i+1} 层</option>)}
                            </select>}
                            <p className="text-xs leading-5 text-slate-600">{!valid ? '请选择有效范围，并以剧场回复结束。' : previewOnly ? '仅生成临时摘要，离开前请复制。不会归档或写入角色记忆。' : '将第 1 至 ' + end + ' 层总结为事件盒，保留最近 ' + (floors.length-end) + ' 层未归档。'}</p>
                            <button type="button" onClick={() => void summarize()} disabled={summarizing || saving || !valid || !draft.title.trim()} className="w-full py-3 rounded-xl bg-violet-600 text-white text-xs font-bold disabled:opacity-40">{summarizing ? '正在总结…' : previewOnly ? '总结选区（仅预览）' : '手动总结'}</button>
                            {preview && <textarea aria-label="选区摘要，长按复制" readOnly className="w-full h-52 rounded-xl p-3 text-sm select-text" value={preview} onFocus={e => e.target.select()} />}
                        </>}
                        {!!draft.pendingArchiveReview && <p className="text-xs">请先在剧场确认或放弃已有草稿。</p>}
                        {summaryError && <p role='alert' className='text-xs text-red-600'>{summaryError}</p>}
                    </div> : <>
                    <div className='grid grid-cols-2 gap-3'>
                        <label><span className='block mb-2 text-[10px] text-slate-500'>累计多少层后归档</span><input type='number' min={2} max={200} value={draft.archiveAfter} onChange={event => update('archiveAfter', Number(event.target.value))} className='w-full px-3 py-2.5 rounded-xl bg-white border border-slate-200 text-sm' /></label>
                        <label><span className='block mb-2 text-[10px] text-slate-500'>至少保留最近几层</span><input type='number' min={1} max={Math.max(1, Number(draft.archiveAfter) - 1)} value={draft.archiveKeepRecent ?? 5} onChange={event => update('archiveKeepRecent', Number(event.target.value))} className='w-full px-3 py-2.5 rounded-xl bg-white border border-slate-200 text-sm' /></label>
                    </div>
                    <p className='text-[10px] leading-5 text-slate-500'>{draft.archiveStrategy === 'vector' ? '达到归档条数后自动提取记忆。续写时按本轮内容在当前分支查找前情。' : '达到归档条数后自动总结为事件盒。'}默认保留最近 5 层。</p>
                    </>}
                </div>}
            </section>
            <section className='pt-6 border-t border-slate-200'>
                <div className='text-[9px] tracking-[.22em] uppercase font-bold text-violet-500'>04 / Lore</div><h2 className='mt-1 text-lg font-semibold'>世界书沙盒</h2><p className='text-[10px] text-slate-500'>从角色挂载项同步并去重；勾选只属于本剧情。</p>
                <div className='mt-3 divide-y divide-slate-100 border-y border-slate-200'>{books.length === 0 ? <div className='py-6 text-center text-xs text-slate-400'>所选角色没有挂载世界书</div> : books.map(book => { const selected = draft.selectedWorldbookIds.includes(book.id); return <button key={book.id} onClick={() => update('selectedWorldbookIds', selected ? draft.selectedWorldbookIds.filter(id => id !== book.id) : [...draft.selectedWorldbookIds, book.id])} className='w-full py-3 flex items-center gap-3 text-left'><span className={`w-4 h-4 rounded border text-[10px] text-center text-white ${selected ? 'bg-violet-600 border-violet-600' : 'border-slate-300'}`}>{selected ? '✓' : ''}</span><span className='min-w-0'><span className='block text-xs font-semibold truncate'>{book.title}</span><span className='block text-[9px] text-slate-400'>{book.category || '未分类'}</span></span></button>; })}</div>
            </section>
            <section className='pt-6 border-t border-slate-200'>
                <div className='text-[9px] tracking-[.22em] uppercase font-bold text-violet-500'>05 / Preset</div><h2 className='mt-1 text-lg font-semibold'>装载剧情预设</h2><p className='text-[10px] text-slate-500'>只支持糯米机专属剧情预设文件；内置预设复制后可编辑。</p>
                <div className='mt-3 flex gap-2'><select value={preset?.id || ''} onChange={event => setDraft(current => ({ ...current, presetId: event.target.value, presetOverride: undefined, updatedAt: Date.now() }))} className='min-w-0 flex-1 px-3 py-3 rounded-xl bg-white border border-slate-200 text-xs'>{presets.map(item => <option key={item.id} value={item.id}>{item.id === preset?.id ? effectivePreset?.document.name || item.name : item.name}</option>)}</select><button onClick={() => fileInput.current?.click()} className='w-11 rounded-xl bg-white border border-slate-200 grid place-items-center'><UploadSimple size={18} /></button><button disabled={!preset} onClick={() => { if (effectivePreset) void downloadStoryPreset(effectivePreset); }} className='w-11 rounded-xl bg-white border border-slate-200 grid place-items-center disabled:opacity-30'><DownloadSimple size={18} /></button></div>
                <input ref={fileInput} type='file' accept='.json,.png,application/json,image/png' className='hidden' onChange={async event => { const file = event.target.files?.[0]; event.currentTarget.value = ''; if (!file) return; const imported = await onImportPreset(file); if (imported) setDraft(current => ({ ...current, presetId: imported.id, presetOverride: undefined, updatedAt: Date.now() })); }} />
                {preset && <div className='mt-3 flex items-center justify-between'><span className='text-[10px] text-slate-500'>启用 {presetStats.enabled}/{presetStats.total} 条 · 按当前顺序与插入位置发送</span><button onClick={() => onEditPreset(preset, draft)} className='text-[10px] font-bold text-violet-600'>打开制作器</button></div>}
                {!draft.writesToCharacterMemory && <div className='mt-5 pt-4 border-t border-slate-200 flex items-start justify-between gap-5'>
                    <div><div className='text-sm font-semibold'>显示剧情时间与地点</div><p className='mt-1 text-[10px] leading-5 text-slate-500'>{autoShareRecipient(draft) ? '自动写入角色记忆已启用，需保留场景条。关闭自动写入后可独立调整。' : '续写时自动补充顶部场景条，不写入角色记忆；关闭时沿用预设原有格式。'}</p></div>
                    <Switch aria-label='显示剧情时间与地点' checked={shouldInjectStorySceneHeader(draft)} disabled={!!autoShareRecipient(draft)} onChange={value => update('showStorySceneHeader', value)} />
                </div>}
                <div className='mt-5 pt-4 border-t border-slate-200'>
                    <div className='flex items-start justify-between gap-5'>
                        <div><div className='text-sm font-semibold'>不发送高级采样参数</div><p className='mt-1 text-[10px] leading-5 text-slate-500'>默认关闭。仅当接口不接受这些字段时开启；开启后不发送 top_p、frequency_penalty 和 presence_penalty。</p></div>
                        <Toggle label='不发送高级采样参数' value={draft.omitSamplingParams === true} onChange={value => update('omitSamplingParams', value)} />
                    </div>
                    {draft.omitSamplingParams && <p className='mt-3 border-l-2 border-amber-400 pl-3 text-[10px] leading-5 text-amber-700'>这会忽略当前预设中的三项参数，包括非默认值。正常支持酒馆参数的接口请保持关闭。</p>}
                </div>
                <div className='mt-5 pt-4 border-t border-slate-200'>
                    <div className='flex items-start justify-between gap-5'>
                        <div><div className='text-sm font-semibold'>400 兼容模式</div><p className='mt-1 text-[10px] leading-5 text-slate-500'>仅当接口提示“最后一条消息必须是 user”时开启。</p></div>
                        <Toggle label='400 兼容模式' value={draft.forceUserLastMessage === true} onChange={value => update('forceUserLastMessage', value)} />
                    </div>
                    {draft.forceUserLastMessage && <p className='mt-3 border-l-2 border-amber-400 pl-3 text-[10px] leading-5 text-amber-700'>开启后会用系统指令代替原生助手预填，可能削弱格式与文风效果。优先建议更换支持该预设的模型。</p>}
                </div>
            </section>
            <section className='pt-6 border-t border-slate-200'>
                <div className='text-[9px] tracking-[.22em] uppercase font-bold text-violet-500'>06 / Budget</div>
                {!draft.writesToCharacterMemory && draft.archiveStrategy === 'summary' && <p className='text-[10px] leading-5 text-slate-500'>下方归档按全量估算。续写时事件盒超过约 8,000 Token 会优先保留近期剧情并检索往事。已配置向量服务时，新增或修改的摘要会在后台向量化，检索时发送查询并补齐缺失向量。失败时使用本地关键词。展开剧场顶部可查看本轮结果。</p>}
                <div className='mt-2 flex items-end justify-between gap-4'><div><h2 className='text-lg font-semibold'>静态配置预算</h2><p className='mt-1 text-[10px] leading-5 text-slate-500'>这里只比较角色、世界书、预设与归档；剧场内会按续写实际使用的完整上下文统计历史、召回和本轮输入。</p></div><strong className='text-2xl font-serif'>{Object.values(tokenPreview).reduce((sum, value) => sum + value, 0).toLocaleString()}</strong></div>
                <div className='mt-4 grid grid-cols-4 gap-2'>{Object.entries({ '角色': tokenPreview.actor, '世界书': tokenPreview.book, '预设': tokenPreview.preset, '归档': tokenPreview.archive }).map(([label, value]) => <div key={label} className='py-3 rounded-xl bg-white border border-slate-200 text-center'><div className='text-[9px] text-slate-400'>{label}</div><div className='mt-1 text-xs font-bold'>{value.toLocaleString()}</div></div>)}</div>
            </section>
            <div className='space-y-3'>
                {!draft.title.trim() && <button type='button' onClick={() => {
                    titleInput.current?.focus({ preventScroll: true });
                    titleInput.current?.scrollIntoView({ block: 'center' });
                }} className='block w-full py-2 text-center text-xs font-semibold text-violet-600 underline underline-offset-4'>还没有起名字哦，点这里给剧情起个名字</button>}
                <button onClick={save} disabled={saving || !draft.title.trim() || !canStart} className='w-full py-4 rounded-2xl bg-slate-900 text-white text-sm font-bold disabled:opacity-30'>{saving ? '正在保存……' : '保存并进入剧情'}</button>
            </div>
        </fieldset></main>
    </div>;
};

export default StoryTheaterEditor;
