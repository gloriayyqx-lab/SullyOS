import { describe, expect, it } from 'vitest';
import { parseStoryMemoryArray as parse, getStoryMemoryFailure, parseStoryMemoryCompletion } from './storyMemoryArray';

describe('event box response diagnostics', () => {
    it.each([
        ['content_filter', { content: '' }, '内容过滤'],
        ['length', { content: '[]' }, '被截断'],
        ['stop', { content: '', reasoning_content: 'private' }, '仅检测到推理'],
        ['stop', { content: '<think>private</think>' }, '思考标签'],
        ['stop', { content: null }, '未提供可读取'],
        ['stop', undefined, '缺少 choices'],
        ['stop', { refusal: 'private' }, '拒绝答复'],
    ] as const)('diagnoses %s without exposing private reasoning', (finish_reason, message, expected) => {
        let failure: unknown;
        try {
            parseStoryMemoryCompletion({ choices: [{ finish_reason, message }], usage: {prompt_tokens: 321, completion_tokens: 7} });
        } catch (error) { failure = error; }
        expect(String(failure)).toContain(expected);
        const details = getStoryMemoryFailure(failure);
        expect(details).toContain('输入 Token：321 · 输出 Token：7');
        expect(details).toContain('finish_reason：' + finish_reason);
        expect(details).not.toContain('private');
    });
});

describe('story memory array', () => {
    it('preserves valid quoted evidence exactly', () => {
        const rows = [{ evidence: '说"好",]\n\\', tags: ['a'] }];
        expect(parse(JSON.stringify(rows))).toEqual(rows);
    });
    it('repairs dialogue, literal newlines and trailing commas without changing evidence', () => {
        expect(parse('[{"evidence":"他说"再见"\n走了","tags":["a",],},]'))
            .toEqual([{ evidence: '他说"再见"\n走了', tags: ['a'] }]);
        expect(parse('[{"content":"他说"好""}]')[0].content).toBe('他说"好"');
    });
    it.each(['', '[,]', '[{"content":"私人剧情"}, {"content":"x"]', '[{"content":"私人剧情"}',
        '[{"content":"x" "room":"y"}]', '[{"content":"a","b"}]', '[] []', '{"events":[]}'])
    ('rejects malformed input without logging raw output %s', raw => {
        let error: unknown;
        try { parse(raw); } catch (e) { error = e; }
        expect(error).toBeInstanceOf(Error);
        expect(String(error)).not.toContain('私人剧情');
        expect(getStoryMemoryFailure(error)).toBe(raw);
    });
});
