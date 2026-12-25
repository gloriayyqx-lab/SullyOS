import React, { useEffect, useId, useRef, useState } from 'react';
import Modal, { MODAL_PRIMARY_BUTTON_CLASS } from '../os/Modal';
import { FIELD_CLASS, FIELD_LABEL_CLASS } from '../os/fieldStyles';
import { useLocalBackHandler } from '../../hooks/useLocalBackHandler';
import { trackEvent } from '../../utils/analytics';
import { EmptyCharacterDocumentError, readCharacterDocument, type CharacterDocumentDraft, type CharacterDocumentFormat } from '../../utils/characterDocument';
import type { PdfExtractionProgress } from '../../utils/pdfText';

interface Props {
    file: File;
    format: CharacterDocumentFormat;
    onClose: () => void;
    onImport: (draft: CharacterDocumentDraft) => Promise<void>;
}

/** 预览期间只持有草稿，确认后才由角色创建入口一次性写入。 */
export default function CharacterDocumentImportModal({ file, format, onClose, onImport }: Props) {
    const [draft, setDraft] = useState<CharacterDocumentDraft | null>(null);
    const [readError, setReadError] = useState('');
    const [readProgress, setReadProgress] = useState<PdfExtractionProgress | null>(null);
    const [saveError, setSaveError] = useState('');
    const [saving, setSaving] = useState(false);
    const savingRef = useRef(false);
    const doneRef = useRef(false);
    const fieldId = useId();

    useEffect(() => {
        let cancelled = false;
        void readCharacterDocument(file, progress => {
            // 关闭预览后在页边界停止继续解析，公共 PDF 解析器负责释放资源。
            if (cancelled) throw new DOMException('用户已关闭导入预览', 'AbortError');
            setReadProgress(progress);
        }).then(result => {
            if (!cancelled) setDraft(result);
        }).catch(error => {
            // 用户已关闭预览或应用已卸载：本次读取已放弃，不再弹提示或重复计数。
            if (cancelled) return;
            const empty = error instanceof EmptyCharacterDocumentError;
            console.warn('[Character] 读取人设文档失败', { format, error });
            setReadError(empty ? error.message : '无法读取文档，请检查文件是否损坏或加密。');
            doneRef.current = true;
            trackEvent('人设文档导入', { 格式: format, 结果: '失败', 原因: empty ? '无正文' : '读取失败' });
        });
        return () => { cancelled = true; };
    }, [file, format]);

    const close = () => {
        if (savingRef.current) return;
        if (!doneRef.current) {
            doneRef.current = true;
            trackEvent('人设文档导入', { 格式: format, 结果: '放弃' });
        }
        onClose();
    };
    useLocalBackHandler(() => { close(); return true; }, 45);

    const save = async () => {
        if (!draft || !draft.name.trim() || !draft.systemPrompt.trim() || savingRef.current) return;
        savingRef.current = true;
        setSaving(true);
        setSaveError('');
        try {
            await onImport({ name: draft.name.trim(), systemPrompt: draft.systemPrompt });
            doneRef.current = true;
            trackEvent('人设文档导入', { 格式: format, 结果: '保存' });
            onClose();
        } catch (error) {
            console.warn('[Character] 保存导入角色失败', { table: 'characters', error });
            trackEvent('人设文档导入', { 格式: format, 结果: '失败', 原因: '写入失败' });
            setSaveError('角色保存失败，请重试。');
        } finally {
            savingRef.current = false;
            setSaving(false);
        }
    };

    return (
        <Modal isOpen title="导入人设文档" onClose={close}
            footer={draft && <button type="button" className={MODAL_PRIMARY_BUTTON_CLASS}
                disabled={saving || !draft.name.trim() || !draft.systemPrompt.trim()} onClick={() => void save()}>
                {saving ? '导入中…' : '导入为新角色'}
            </button>}>
            {readError ? <p role="alert" className="py-3 text-sm text-red-600">{readError}</p>
                : !draft ? <p className="py-3 text-sm text-slate-500" role="status">
                    {readProgress ? `正在读取 PDF · ${readProgress.page}/${readProgress.totalPages} 页` : '正在读取文档…'}
                </p>
                : <div className="space-y-3 py-1">
                    <div>
                        <label className={FIELD_LABEL_CLASS} htmlFor={fieldId + '-name'}>角色姓名</label>
                        <input id={fieldId + '-name'} className={FIELD_CLASS} value={draft.name} disabled={saving}
                            onChange={event => setDraft({ ...draft, name: event.target.value })} placeholder="填写角色姓名" />
                    </div>
                    <div>
                        <label className={FIELD_LABEL_CLASS} htmlFor={fieldId + '-prompt'}>核心指令</label>
                        <textarea id={fieldId + '-prompt'} className={`${FIELD_CLASS} h-64 resize-none vr-reader-scroll`}
                            value={draft.systemPrompt} disabled={saving} onChange={event => setDraft({ ...draft, systemPrompt: event.target.value })} />
                    </div>
                    {format === 'PDF' && <p className="text-xs text-slate-500">仅导入 PDF 中可提取的文字，不包含图像中的文字。</p>}
                    {saveError && <p role="alert" className="text-sm text-red-600">{saveError}</p>}
                </div>}
        </Modal>
    );
}
