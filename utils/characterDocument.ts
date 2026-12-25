import type { CharacterProfile } from '../types';
import type { PdfExtractionProgress } from './pdfText';

export type CharacterDocumentFormat = 'DOCX' | 'TXT' | 'MD' | 'PDF';
export type CharacterDocumentDraft = Pick<CharacterProfile, 'name' | 'systemPrompt'>;

export function getCharacterDocumentFormat(name: string): CharacterDocumentFormat | null {
    if (/\.pdf$/i.test(name)) return 'PDF';
    if (/\.docx$/i.test(name)) return 'DOCX';
    if (/\.txt$/i.test(name)) return 'TXT';
    if (/\.(md|markdown)$/i.test(name)) return 'MD';
    return null;
}

export class EmptyCharacterDocumentError extends Error {
    constructor(message = '这个文件没有可导入的文字') {
        super(message);
        this.name = 'EmptyCharacterDocumentError';
    }
}

/** 只在本机读取正文，不调用模型、不写数据库，也不解析为角色卡配置。 */
export async function readCharacterDocument(
    file: File,
    onPdfProgress?: (progress: PdfExtractionProgress) => void,
): Promise<CharacterDocumentDraft> {
    const format = getCharacterDocumentFormat(file.name);
    if (!format) throw new Error('请使用 PDF、DOCX、TXT 或 Markdown 文件');
    const systemPrompt = (format === 'PDF'
        // 不传 maxPages：人设导入须读取所有页，不借用学习 App 的页数上限。
        ? (await (await import('./pdfText')).extractPdfText(await file.arrayBuffer(), { onProgress: onPdfProgress })).text
        : format === 'DOCX'
        ? await (await import('./docxText')).extractDocxText(file)
        : (await (await import('./vrWorld/decodeText')).decodeTextFile(file)).text
    ).replace(/\r\n?/g, '\n');
    if (!systemPrompt.trim()) {
        throw new EmptyCharacterDocumentError(format === 'PDF'
            ? '这个 PDF 没有可导入的文字。扫描版或图片版请先进行文字识别（OCR）。'
            : undefined);
    }
    return {
        name: file.name.replace(/\.(pdf|docx|txt|md|markdown)$/i, '').trim(),
        systemPrompt,
    };
}
