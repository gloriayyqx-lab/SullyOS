// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { File as NodeFile } from 'node:buffer';
import JSZip from 'jszip';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EmptyCharacterDocumentError, getCharacterDocumentFormat, readCharacterDocument } from './characterDocument';
import type { ExtractPdfTextOptions } from './pdfText';
import CharacterDocumentImportModal from '../components/character/CharacterDocumentImportModal';

const trackEventMock = vi.hoisted(() => vi.fn());
const extractPdfTextMock = vi.hoisted(() => vi.fn());
vi.mock('./pdfText', () => ({ extractPdfText: extractPdfTextMock }));
vi.mock('./analytics', async importOriginal => ({
    ...(await importOriginal<typeof import('./analytics')>()),
    trackEvent: trackEventMock,
}));

const makeFile = (name: string, contents: string | Uint8Array) => new NodeFile([contents], name) as unknown as File;

describe('人设文档导入', () => {
    it('区分文档与原来的 JSON/PNG 卡片，保留 TXT 的段落及 Markdown 原文', async () => {
        const text = '  角色设定\n\n# 核心性格\n- 保留原文\n';
        for (const extension of ['txt', 'MD', 'markdown']) {
            await expect(readCharacterDocument(makeFile('甲乙.' + extension, text))).resolves.toEqual({
                name: '甲乙', systemPrompt: text,
            });
        }
        expect(getCharacterDocumentFormat('角色.json')).toBeNull();
        expect(getCharacterDocumentFormat('角色.png')).toBeNull();
        expect(getCharacterDocumentFormat('角色.doc')).toBeNull();
        await expect(readCharacterDocument(makeFile('角色.txt', new Uint8Array([0xd6, 0xd0, 0xce, 0xc4]))))
            .resolves.toEqual({ name: '角色', systemPrompt: '中文' });
    });

    it('从真实 Word 文件按段落、文本及换行提取核心人设，不读取图像', async () => {
        const zip = new JSZip().file('word/document.xml',
            '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
            '<w:p><w:r><w:t>第一段</w:t><w:br/><w:t>换行</w:t></w:r></w:p>' +
            '<w:p><w:r><w:t>第二段</w:t></w:r></w:p></w:body></w:document>');
        const file = makeFile('人物·设定.docx', await zip.generateAsync({ type: 'uint8array' }));
        await expect(readCharacterDocument(file)).resolves.toEqual({
            name: '人物·设定', systemPrompt: '第一段\n换行\n第二段',
        });
    });

    it('拒绝空正文和损坏的 Word，并保留原始解析错误', async () => {
        await expect(readCharacterDocument(makeFile('空白.txt', '  \n  '))).rejects.toBeInstanceOf(EmptyCharacterDocumentError);
        await expect(readCharacterDocument(makeFile('破损.docx', 'not a zip'))).rejects.toBeInstanceOf(Error);
    });

    it('PDF 接入共用逐页解析器，不限页数、不插入页数说明或改写正文', async () => {
        const progress = vi.fn();
        const source = '# 第一页\n\n第二页完整正文';
        extractPdfTextMock.mockImplementationOnce(async (_data: ArrayBuffer, options: ExtractPdfTextOptions) => {
            options.onProgress?.({ page: 1, totalPages: 2 });
            options.onProgress?.({ page: 2, totalPages: 2 });
            return { text: source, pageCount: 2, extractedPages: 2 };
        });
        expect(getCharacterDocumentFormat('人设.PDF')).toBe('PDF');
        await expect(readCharacterDocument(makeFile('人设.PDF', 'pdf'), progress)).resolves.toEqual({
            name: '人设', systemPrompt: source,
        });
        expect(extractPdfTextMock).toHaveBeenCalledWith(expect.anything(), { onProgress: progress });
        expect(progress.mock.calls).toEqual([[{ page: 1, totalPages: 2 }], [{ page: 2, totalPages: 2 }]]);
    });
});

describe('人设导入预览', () => {
    let host: HTMLDivElement;
    let root: Root;
    const onClose = vi.fn();
    const onImport = vi.fn(async (_draft: {name: string; systemPrompt: string}) => {});

    beforeEach(() => {
        vi.clearAllMocks();
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        host = document.createElement('div');
        document.body.append(host);
        root = createRoot(host);
    });
    afterEach(async () => {
        await act(async () => root.unmount());
        host.remove();
        vi.restoreAllMocks();
    });

    const render = async (file = makeFile('私人文件.md', '# 绝密设定')) => {
        await act(async () => root.render(React.createElement(CharacterDocumentImportModal, {
            file, format: getCharacterDocumentFormat(file.name)!, onClose, onImport,
        })));
    };
    const click = async (label: string) => {
        const button = Array.from(host.querySelectorAll('button')).find(item => item.textContent === label || item.getAttribute('aria-label') === label);
        expect(button).toBeDefined();
        await act(async () => { button!.click(); });
    };
    const change = async (element: HTMLInputElement | HTMLTextAreaElement, value: string) => {
        await act(async () => {
            Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), 'value')!.set!.call(element, value);
            element.dispatchEvent(new Event('input', { bubbles: true }));
            element.dispatchEvent(new Event('change', { bubbles: true }));
        });
    };

    it('预览与关闭不会创建角色，也不会上报文件名和正文', async () => {
        await render();
        await vi.waitFor(() => expect(host.querySelector('textarea')?.value).toBe('# 绝密设定'));
        expect(host.querySelector('input')?.value).toBe('私人文件');
        expect(onImport).not.toHaveBeenCalled();
        await click('关闭');
        expect(onClose).toHaveBeenCalledTimes(1);
        expect(onImport).not.toHaveBeenCalled();
        expect(trackEventMock).toHaveBeenCalledWith('人设文档导入', { 格式: 'MD', 结果: '放弃' });
        expect(JSON.stringify(trackEventMock.mock.calls)).not.toMatch(/私人文件|绝密设定/);
    });

    it('确认才创建角色；保存失败保留编辑后的草稿和原始错误，重试成功才统计保存', async () => {
        const failure = new Error('模拟磁盘写入失败');
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        await render();
        await vi.waitFor(() => expect(host.querySelector('textarea')).not.toBeNull());
        await change(host.querySelector('input')!, '测试新角色');
        await change(host.querySelector('textarea')!, '修改后的完整人设');
        onImport.mockRejectedValueOnce(failure);
        await click('导入为新角色');
        expect(onImport).toHaveBeenCalledWith({ name: '测试新角色', systemPrompt: '修改后的完整人设' });
        expect(onClose).not.toHaveBeenCalled();
        expect(host.querySelector('textarea')?.value).toBe('修改后的完整人设');
        expect(warn).toHaveBeenCalledWith('[Character] 保存导入角色失败', { table: 'characters', error: failure });
        expect(trackEventMock).toHaveBeenCalledWith('人设文档导入', { 格式: 'MD', 结果: '失败', 原因: '写入失败' });
        expect(trackEventMock).not.toHaveBeenCalledWith('人设文档导入', { 格式: 'MD', 结果: '保存' });
        await click('导入为新角色');
        expect(onClose).toHaveBeenCalledTimes(1);
        expect(trackEventMock).toHaveBeenCalledWith('人设文档导入', { 格式: 'MD', 结果: '保存' });
        expect(JSON.stringify(trackEventMock.mock.calls)).not.toMatch(/私人文件|绝密设定|测试新角色|修改后的完整人设|模拟磁盘写入失败/);
    });

    it('损坏的 Word 提示读取失败，记录原始错误但不创建角色', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        await render(makeFile('私人文档.docx', 'invalid zip'));
        await vi.waitFor(() => expect(host.querySelector('[role="alert"]')?.textContent).toContain('无法读取文档'));
        expect(warn).toHaveBeenCalledWith('[Character] 读取人设文档失败', { format: 'DOCX', error: expect.any(Error) });
        expect(trackEventMock).toHaveBeenCalledWith('人设文档导入', { 格式: 'DOCX', 结果: '失败', 原因: '读取失败' });
        expect(onImport).not.toHaveBeenCalled();
        expect(host.querySelector('textarea')).toBeNull();
        await click('关闭');
        expect(trackEventMock).not.toHaveBeenCalledWith('人设文档导入', { 格式: 'DOCX', 结果: '放弃' });
        expect(JSON.stringify(trackEventMock.mock.calls)).not.toContain('私人文档');
    });

    it('PDF 读取时显示页数进度，完整文字进入原预览并确认保存', async () => {
        let finish!: () => void;
        const gate = new Promise<void>(resolve => { finish = resolve; });
        extractPdfTextMock.mockImplementationOnce(async (_data: ArrayBuffer, options: ExtractPdfTextOptions) => {
            options.onProgress?.({ page: 1, totalPages: 2 });
            await gate;
            options.onProgress?.({ page: 2, totalPages: 2 });
            return { text: '私有第一页\n\n私有第二页', pageCount: 2, extractedPages: 2 };
        });
        await render(makeFile('私有人设.pdf', 'pdf'));
        await vi.waitFor(() => expect(host.querySelector('[role="status"]')?.textContent).toContain('1/2 页'));
        expect(onImport).not.toHaveBeenCalled();
        await act(async () => finish());
        await vi.waitFor(() => expect(host.querySelector('textarea')?.value).toBe('私有第一页\n\n私有第二页'));
        await click('导入为新角色');
        expect(onImport).toHaveBeenCalledWith({ name: '私有人设', systemPrompt: '私有第一页\n\n私有第二页' });
        expect(trackEventMock).toHaveBeenCalledWith('人设文档导入', { 格式: 'PDF', 结果: '保存' });
        expect(JSON.stringify(trackEventMock.mock.calls)).not.toMatch(/私有人设|私有第一页|私有第二页/);
    });

    it('无文字的 PDF 给出 OCR 提示，不写入空白角色', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        extractPdfTextMock.mockResolvedValueOnce({ text: '', pageCount: 1, extractedPages: 1 });
        await render(makeFile('扫描版.pdf', 'pdf'));
        await vi.waitFor(() => expect(host.querySelector('[role="alert"]')?.textContent).toContain('OCR'));
        expect(onImport).not.toHaveBeenCalled();
        expect(warn).toHaveBeenCalledWith('[Character] 读取人设文档失败', { format: 'PDF', error: expect.any(EmptyCharacterDocumentError) });
        expect(trackEventMock).toHaveBeenCalledWith('人设文档导入', { 格式: 'PDF', 结果: '失败', 原因: '无正文' });
    });
});
