import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Emoji } from '../../types';
import { stickerLink } from '../../utils/emojiOriginals';
import { reportOfflineStickerResult, saveOfflineStickers, type OfflineStickerResult } from '../../utils/emojiOffline';
import Modal, { MODAL_PRIMARY_BUTTON_CLASS, MODAL_SECONDARY_BUTTON_CLASS } from '../os/Modal';
import { useLocalBackHandler } from '../../hooks/useLocalBackHandler';

export default function EmojiOfflineDialog({ rows, onClose, onSaved }: { rows: Emoji[]; onClose: () => void; onSaved: () => Promise<void> }) {
    const total = rows.filter(row => stickerLink(row)).length;
    const [progress, setProgress] = useState<OfflineStickerResult>({ total, saved: 0, failed: 0, skipped: 0 });
    const [stage, setStage] = useState<'ready' | 'running' | 'stopping' | 'done'>('ready');
    const [error, setError] = useState('');
    const controller = useRef<AbortController>();
    const alive = useRef(true);
    useEffect(() => { alive.current = true; return () => { alive.current = false; controller.current?.abort(); }; }, []);
    const stop = () => { controller.current?.abort(); setStage('stopping'); };
    const close = () => { if (stage === 'running') stop(); else if (stage !== 'stopping') onClose(); };
    useLocalBackHandler(() => { close(); return true; }, 45);
    const start = async () => {
        if (controller.current || !total) return;
        const task = new AbortController();
        controller.current = task;
        setStage('running');
        try {
            const result = await saveOfflineStickers(rows, task.signal, value => { if (alive.current) setProgress(value); });
            reportOfflineStickerResult(result, task.signal.aborted);
            if (alive.current) setProgress(result);
            await onSaved();
        } catch (error) {
            console.warn('[Emoji] offline save refresh failed', { table: 'emojis', error });
            if (alive.current) setError('读取或刷新表情库失败，请重新打开表情管理查看已保存的图片。');
        } finally {
            controller.current = undefined;
            if (alive.current) setStage('done');
        }
    };
    const completed = progress.saved + progress.failed + progress.skipped;
    return createPortal(<Modal isOpen title="保存图床原图到本机" onClose={close} footer={stage === 'ready' ?
        <button className={MODAL_PRIMARY_BUTTON_CLASS} disabled={!total} onClick={start}>保存 {total} 张原图</button> : stage === 'done' ?
        <button className={MODAL_PRIMARY_BUTTON_CLASS} onClick={close}>完成</button> :
        <button className={MODAL_SECONDARY_BUTTON_CLASS} disabled={stage === 'stopping'} onClick={stop}>{stage === 'stopping' ? '正在停止…' : '停止'}</button>}>
        <p className="text-sm text-slate-600">读取成功的原图将永久保存在本机，并随完整及媒体备份保存。已有分组和名称不变，失败的链接会保留。</p>
        {stage !== 'ready' && <p className="mt-3 text-sm" role="status">{stage === 'done' ? '已结束' : '正在保存'} {completed} / {total}：已保存 {progress.saved} 张，失败 {progress.failed} 张，跳过 {progress.skipped} 张。</p>}
        {stage === 'done' && progress.failed > 0 && <p className="mt-2 text-sm text-slate-600">失败的图片可联网重试，或从可以读取原图的设备导入离线表情包。</p>}
        {error && <p role="alert" className="mt-2 text-sm text-red-600">{error}</p>}
    </Modal>, document.body);
}
