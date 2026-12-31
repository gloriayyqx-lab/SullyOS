import { readAssistantMessage, splitInlineThinking } from '../assistantThinking';
import { isOutputLimitReason, readFinishReason } from '../outputLimit';

// Keep private output off Error objects, logs and persistent storage.
const replies = new WeakMap<Error, string>();
export const getStoryMemoryFailure = (error: unknown) =>
    error instanceof Error ? replies.get(error) ?? '' : '';

export function parseStoryMemoryCompletion(data: any): any[] {
    const choice = data?.choices?.[0];
    const message = choice?.message;
    const reason = readFinishReason(data)?.trim().toLowerCase();
    const parts = readAssistantMessage(message);
    const split = splitInlineThinking(parts.content);
    const body = split.content.trim();
    const thinking = !!(parts.reasoning.trim() || split.reasoning.trim());
    const reject = (why: string): never => {
        throw new Error('事件盒回复：' + why + '，本批未写入');
    };
    try {
        if ([reason, choice?.native_finish_reason].some(r => typeof r === 'string' && /^(content_filter|safety|blocked)$/i.test(r.trim())))
            reject('接口报告内容过滤');
        if (message?.refusal) reject('接口返回拒绝答复');
        if (isOutputLimitReason(reason)) reject('记忆提取输出被截断');
        if (!message) reject('响应缺少 choices[0].message');
        if (!body) {
            if (parts.content.trim()) reject('去除思考标签后没有可用正文');
            if (thinking) reject('仅检测到推理内容，未收到记忆正文');
            reject('接口未提供可读取的记忆正文');
        }
        return parseStoryMemoryArray(body);
    } catch (error) {
        if (error instanceof Error) {
            const count = (n: unknown) => typeof n === 'number' ? n : '未提供';
            replies.set(error, [
                'finish_reason：' + (reason && /^[a-z0-9_-]{1,40}$/.test(reason) ? reason : '未知'),
                '输入 Token：' + count(data?.usage?.prompt_tokens) + ' · 输出 Token：' + count(data?.usage?.completion_tokens),
                '接口消息文本：' + parts.content.length + ' 字符 · 可用正文：' + body.length + ' 字符',
                '检测到推理内容：' + (thinking ? '是' : '否'),
                ...(getStoryMemoryFailure(error) ? ['提取回复正文：', body] : []),
            ].join('\n'));
        }
        throw error;
    }
}

// Never synthesize missing fields or closing delimiters. Only escape pairs
// of interior quotes when neither can terminate a JSON token.
function normalizeArray(text: string): string {
    let result = '', inString = false, quoted = false;
    for (let i = 0; i < text.length; i++) {
        const c = text[i];
        if (inString && c === '\\') {
            result += c + (text[++i] ?? '');
            continue;
        }
        if (c === '"') {
            if (!inString) inString = true;
            else if (/^\s*[:,}\]]/.test(text.slice(i + 1))) {
                if (quoted) return text;
                inString = false;
            } else {
                if (/^\s*["{\[]/.test(text.slice(i + 1)) && !(quoted && text[i + 1] === '"')) return text;
                quoted = !quoted;
                result += '\\';
            }
        } else if (inString && /[\r\n\t]/.test(c)) {
            result += JSON.stringify(c).slice(1, -1);
            continue;
        } else if (!inString && c === ',' && /^\s*[}\]]/.test(text.slice(i + 1))) {
            if (/[\[{,]\s*$/.test(result)) return text;
            continue;
        }
        result += c;
    }
    return inString || quoted ? text : result;
}

export function parseStoryMemoryArray(raw: string): any[] {
    const fail = (reason: string): never => {
        const error = new Error('事件盒回复：' + reason + '，本批未写入，请重试');
        replies.set(error, raw);
        throw error;
    };
    const text = raw.trim().replace(/^\x60{3}(?:json)?\s*([\s\S]*?)\s*\x60{3}$/i, '$1').trim();
    if (!text) return fail('提取正文为空');
    if (!text.startsWith('[') || !text.endsWith(']')) return fail('需要完整的 JSON 数组');
    try { return JSON.parse(text); } catch {
        try { return JSON.parse(normalizeArray(text)); } catch {
            return fail('JSON 语法错误，无法安全修复');
        }
    }
}
