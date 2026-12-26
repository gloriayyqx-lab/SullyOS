import { afterEach, expect, it } from 'vitest';
import { previewWorldbookSections } from './apiCallLog';
import { storyAnchorPrompt, selectManualRange } from './storyExtras';
import { beginDebugPreview, debugPreview, setDebugEnabled, linkDebugResponse, noteDebugIssue } from './apiDebugPreview';
import type { Message, CharacterProfile } from '../types';

it('世界书片段不带入后续对话', () => {
    expect(previewWorldbookSections('[system]\n## 世界书\n海边城市设定。\n[user]\n你好')).toBe('## 世界书\n海边城市设定。');
});
afterEach(() => setDebugEnabled(false));
it('人格锚点按已完成回复计轮，留空不注入', () => {
    const actors = [{name:'甲',storyPersonalityAnchor:'寡言',storyAnchorInterval:3},{name:'乙',storyPersonalityAnchor:'  '}] as CharacterProfile[];
    const row = {role:'assistant'} as Message;
    expect(storyAnchorPrompt(actors,[])).toContain('寡言');
    expect(storyAnchorPrompt(actors,[row])).toBe('');
    expect(storyAnchorPrompt(actors,[row,row,row])).not.toContain('乙');
    expect(storyAnchorPrompt(actors,[row,row,row])).toContain('甲');
});
it('拒绝不完整的轮次或失效范围', () => {
    const rows = [{id:1,role:'user'},{id:2,role:'assistant'}] as Message[];
    expect(() => selectManualRange(rows,{first:1,last:1,count:1})).toThrow('回复');
    expect(() => selectManualRange(rows,{first:1,last:3,count:2})).toThrow('变化');
});
it('只保留本次启用期间的五条脱敏正文，含格式失败状态', () => {
    expect(beginDebugPreview()).toBeUndefined();
    setDebugEnabled(true);
    const capture = beginDebugPreview()!;
    const data = {choices:[{finish_reason:'stop',message:{content:'<think>隐藏</think>正文', reasoning_content:'秘密'}}],usage:{completion_tokens_details:{reasoning_tokens:50}}};
    linkDebugResponse(data,'5'); noteDebugIssue(data,'事件格式未通过校验');
    for(let i=0;i<6;i++) capture(String(i),{apiKey:'秘密',messages:[{role:'user',content:'Bearer abcd sk-123456789'}]},data,'');
    expect(debugPreview('0')).toBeUndefined();
    expect(debugPreview('5')).toMatchObject({output:'正文',finish:'stop',reasoningTokens:50,issue:'事件格式未通过校验'});
    expect(JSON.stringify(debugPreview('5'))).not.toMatch(/abcd|123456789|秘密|隐藏<\/think>/);
    setDebugEnabled(false); setDebugEnabled(true);
    capture('late',{},data,'');
    expect(debugPreview('late')).toBeUndefined();
    expect(debugPreview('5')).toBeUndefined();
});
it('流式正文拼合，不混入思考字段', () => {
    setDebugEnabled(true);
    beginDebugPreview()!('stream',{},undefined,'data: {"choices":[{"delta":{"content":"前","reasoning_content":"秘密"}}]}\ndata: {"choices":[{"delta":{"content":"后"},"finish_reason":"stop"}]}\ndata: [DONE]');
    expect(debugPreview('stream')).toMatchObject({output:'前后',finish:'stop'});
});
