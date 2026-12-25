import { createRequire } from 'node:module';
import { File as NodeFile } from 'node:buffer';
import { describe, expect, it, vi } from 'vitest';
import { EmptyCharacterDocumentError, readCharacterDocument } from './characterDocument';

// Node 的 PDF.js 使用 fake worker，需要文件系统路径而非浏览器构建后的资源 URL。
// 只替换 worker 地址，仍运行真正的 PDF.js 文本提取。
vi.mock('pdfjs-dist/build/pdf.worker.min.js?url', () => ({
    default: createRequire(import.meta.url).resolve('pdfjs-dist/build/pdf.worker.min.js'),
}));

/** 构造具有实际页表、内容流和交叉引用表的 PDF，无需依赖网络或用户文档。 */
function textPdf(pages: string[]): File {
    const pageIds = pages.map((_, index) => 4 + index * 2);
    const objects = [
        '<< /Type /Catalog /Pages 2 0 R >>',
        `<< /Type /Pages /Count ${pages.length} /Kids [${pageIds.map(id => id + ' 0 R').join(' ')}] >>`,
        '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    ];
    for (const [index, page] of pages.entries()) {
        const stream = page ? `BT /F1 12 Tf 72 720 Td (${page}) Tj ET` : '0 0 80 80 re f';
        objects.push(
            `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${pageIds[index] + 1} 0 R >>`,
            `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
        );
    }
    let document = '%PDF-1.4\n';
    const offsets = objects.map((object, index) => {
        const offset = document.length;
        document += `${index + 1} 0 obj\n${object}\nendobj\n`;
        return offset;
    });
    const xref = document.length;
    document += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
    for (const offset of offsets) document += `${String(offset).padStart(10, '0')} 00000 n \n`;
    document += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    return new NodeFile([document], '完整人设.pdf', { type: 'application/pdf' }) as unknown as File;
}

describe('真实 PDF 人设文档导入', () => {
    it('PDF.js 逐页提取实际文件，保留所有页面的可读正文', async () => {
        const progress = vi.fn();
        await expect(readCharacterDocument(textPdf(['Character persona', 'Complete second page']), progress))
            .resolves.toEqual({
                name: '完整人设',
                systemPrompt: 'Character persona\n\nComplete second page',
            });
        expect(progress.mock.calls).toEqual([[{ page: 1, totalPages: 2 }], [{ page: 2, totalPages: 2 }]]);
    });

    it('实际不含文字层的 PDF 不会产生空白人设', async () => {
        await expect(readCharacterDocument(textPdf(['']))).rejects.toBeInstanceOf(EmptyCharacterDocumentError);
    });
});
