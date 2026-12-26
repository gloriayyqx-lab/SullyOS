import { readAssistantMessage, splitInlineThinking } from './assistantThinking';

type Preview = { prompt: string; output: string; finish: string; reasoningTokens?: number; issue?: string };
const previews = new Map<string, Preview>();
let enabled = false, generation = 0;
let ids = new WeakMap<object, string>();
const issues = new Map<string,string>();
export function debugEnabled() { return enabled; }
export function setDebugEnabled(value: boolean) {
    generation++;
    enabled = value;
    previews.clear(); issues.clear(); ids = new WeakMap();
}
export function debugPreview(id: string) { return previews.get(id); }
export function linkDebugResponse(data: unknown, id: string) {
    if (enabled && data && typeof data === 'object') ids.set(data, id);
}
export function noteDebugIssue(data: object, issue: '事件格式未通过校验' | '摘要正文未通过校验') {
    const id = ids.get(data);
    if (!id) return;
    const item = previews.get(id);
    if (item) item.issue = issue;
    else {
        issues.set(id, issue);
        if (issues.size > 5) issues.delete(issues.keys().next().value!);
    }
}

function redact(text: string) {
    const clean = text.replace(/data:[^,\s]+;base64,[\w+/=]+/gi,'[媒体已隐藏]')
        .replace(/(Bearer\s+|(?:api[_-]?key|access_token|authorization|password|secret|token)["']?\s*[:=]\s*["']?)(?:Bearer\s+)?[^\s"',&}]+/gi,'$1[已隐藏]')
        .replace(/\b(?:sk-[\w-]{6,}|AIza[\w-]{20,})/g,'[已隐藏]');
    return clean.length <= 120000 ? clean : clean.slice(0,60000) + '\n…中间内容超出预览上限…\n' + clean.slice(-60000);
}

export function beginDebugPreview() {
    if (!enabled) return;
    const ticket = generation;
    return (id: string, body: unknown, data: any, raw: string) => {
        if (!enabled || generation !== ticket) return;
        try {
            const request = typeof body === 'string' ? JSON.parse(body) : body as any;
            const prompt = (Array.isArray(request?.messages) ? request.messages : []).map((m: any) => {
                const content = typeof m?.content === 'string' ? m.content : Array.isArray(m?.content)
                    ? m.content.map((part: any) => part?.type === 'text' ? part.text : '[非文本内容]').join('\n') : '';
                return '[' + String(m?.role || '') + ']\n' + content;
            }).join('\n\n');
            let output = '', finish = '', reasoningTokens: number | undefined;
            function collect(frame: any) {
                const choice = frame?.choices?.[0];
                const message = choice?.message ?? choice?.delta;
                if (message) output += readAssistantMessage(message).content;
                if (typeof choice?.finish_reason === 'string') finish = choice.finish_reason;
                if (!finish && typeof choice?.native_finish_reason === 'string') finish = choice.native_finish_reason;
                const tokens = frame?.usage?.completion_tokens_details?.reasoning_tokens ?? frame?.usage?.output_tokens_details?.reasoning_tokens;
                if (typeof tokens === 'number') reasoningTokens = tokens;
            }
            let malformed = false;
            if (data) collect(data);
            else for (const line of raw.split(/\r?\n/)) {
                if (!line.startsWith('data:')) continue;
                const part = line.slice(5).trim();
                if (!part || part === '[DONE]') continue;
                try { collect(JSON.parse(part)); } catch { malformed = true; /* 标记异常帧，不打印原文 */ }
            }
            previews.set(id, {prompt: redact(prompt), output: redact(splitInlineThinking(output).content),
                finish: redact(finish).slice(0,80), reasoningTokens, issue: issues.get(id) || (malformed ? '部分流式数据无法解析' : undefined)});
            issues.delete(id);
            if (previews.size > 5) previews.delete(previews.keys().next().value!);
        } catch (error) {
            console.warn('[ApiDebug] 解析临时请求失败', error instanceof Error ? error.name : '未知错误');
        }
    };
}
