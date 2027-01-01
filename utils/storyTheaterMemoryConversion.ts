import type {CharacterProfile,Message,StoryTheaterArchive,StoryTheaterEntry} from '../types';
import {DB,openDB} from './db';
import {parseLocalDateKey} from './localDate';
import {storySummaryBoxes} from './storySummaryBoxes';
import {extractMemoriesFromBuffer} from './memoryPalace/extraction';
import {buildAutoArchiveFragments,mergePalaceFragmentsIntoMemories,type LightLLMConfig} from './memoryPalace/pipeline';
import {vectorizeAndStore} from './memoryPalace/vectorStore';
import {ensureFloat32} from './memoryPalace/db';
import {bm25Index} from './memoryPalace/bm25Index';
import {notifyMemoryNodesChanged} from './memoryPalace/nodeChanges';
import {MEMORY_AUTO_ARCHIVE_SYNC_EVENT} from './memoryPalace/autoArchive';
import type {EmbeddingConfig,MemoryNode,MemoryVector,RemoteVectorConfig} from './memoryPalace/types';
import {autoShareRecipient,storyDateKey} from './storyMemoryDates';
import {acquireArchiveLock} from './storyTheaterArchive';

type Receipt=NonNullable<StoryTheaterArchive['memoryConversions']>[string];
type Entry={node:MemoryNode;vector:MemoryVector};
const running=new Set<string>();

/** This is an explicit memory date, not a message timestamp or a story clock. */
export function storyMemoryDate(date:string):number {
 const parsed=parseLocalDateKey(date);
 if(!parsed)throw new Error('请填写有效的记忆日期');
 parsed.setHours(12,0,0,0);
 return parsed.getTime();
}

/** The normal extractor limits each message to 600 characters. Split without dropping the tail. */
export function storyArchiveExtractionMessages(archive:StoryTheaterArchive,charId:string,date:string):Message[]{
 const timestamp=storyMemoryDate(date),text=archive.summary?.trim();
 if(archive.strategy!=='summary'||!text)throw new Error('这个事件盒没有可转化的摘要');
 if(text.length>20000)throw new Error('单个事件盒超过 2 万字，请先导出后分段整理');
 const points=Array.from(text),messages:Message[]=[];
 for(let i=0;i<points.length;i+=240)messages.push({id:-(messages.length+1),charId,role:'system',type:'text',timestamp,content:`【剧情事件盒摘要，第 ${messages.length+1} 段】\n${points.slice(i,i+240).join('')}`} as Message);
 return messages;
}

const sourceKey=(entry:StoryTheaterEntry,archive:StoryTheaterArchive)=>JSON.stringify([
 entry.title,entry.mask,entry.writesToCharacterMemory,archive.id,archive.strategy,archive.summary,archive.fromMessageId,archive.toMessageId,
]);

/** Nodes, neural links and the per-box receipt either all commit or all roll back. */
export async function commitStoryMemoryConversion(snapshot:StoryTheaterEntry,archive:StoryTheaterArchive,char:CharacterProfile,date:string,nodes:MemoryNode[],entries:Entry[],skipped:number,automatic=false){
 const palace=!!char.memoryPalaceEnabled;
 const saved=palace?entries.map(e=>e.node):nodes;
 const linked=buildAutoArchiveFragments(saved,0,true)?.fragments??[];
 const fragments=palace?linked:linked.map(({palaceMemoryId,...fragment})=>({...fragment,mood:'story'}));
 const receipt:Receipt={date,convertedAt:Date.now(),destination:palace?'palace':'neural',memoryIds:saved.map(n=>n.id),skipped};
 const db=await openDB();
 const updated=await new Promise<StoryTheaterEntry>((resolve,reject)=>{
  const tx=db.transaction(['story_theaters','characters','memory_nodes','memory_vectors'],'readwrite');
  let failure:unknown,entry:StoryTheaterEntry;
  tx.oncomplete=()=>resolve(entry);
  tx.onerror=()=>reject(failure??tx.error);
  tx.onabort=()=>reject(failure??tx.error??new Error('记忆转化未保存，请重试'));
  const storyRead=tx.objectStore('story_theaters').get(snapshot.id),charRead=tx.objectStore('characters').get(char.id);
  let pending=2;
  const finish=()=>{
   if(--pending)return;
   try{
    const fresh=storyRead.result as StoryTheaterEntry|undefined,character=charRead.result as CharacterProfile|undefined;
    const source=fresh && storySummaryBoxes(fresh.archives).find(box=>box.id===archive.id);
    if(!fresh||!source||!character||!fresh.characterIds.includes(char.id))throw new Error('剧情、事件盒或接收角色已变更，请重新打开后再试');
    if(fresh.branch)throw new Error('分支剧情与角色记忆隔离，不能转化为角色记忆');
    if(source.memoryConversions?.[char.id])throw new Error('这个事件盒已经转化给该角色，无需重复操作');
    if(automatic&&(autoShareRecipient(fresh)!==char.id||source.autoShareRecipientId!==char.id||storyDateKey(source.storyDate)!==date))throw new Error('自动写入设置或剧情日期已变更');
    if(sourceKey(fresh,source)!==sourceKey(snapshot,archive)||!!character.memoryPalaceEnabled!==palace)throw new Error('来源或角色记忆设置已变更，本次未保存，请重试');
    for(const {node,vector} of entries){
     if(node.charId!==char.id||vector.charId!==char.id||node.id!==vector.memoryId)throw new Error('记忆所属角色不匹配');
     const floats=ensureFloat32(vector.vector);
     tx.objectStore('memory_nodes').put(node);
     tx.objectStore('memory_vectors').put({...vector,vector:new Uint8Array(floats.buffer.slice(floats.byteOffset,floats.byteOffset+floats.byteLength))});
    }
    if(fragments.length)tx.objectStore('characters').put({...character,memories:mergePalaceFragmentsIntoMemories(character.memories??[],fragments)});
    const archives=fresh.archives.map(batch=>{
     if(batch.id!==source.batchId)return batch;
     if(!source.reviewItemId)return {...batch,memoryConversions:{...batch.memoryConversions,[char.id]:receipt}};
     return {...batch,reviewItems:batch.reviewItems!.map(item=>item.id===source.reviewItemId
      ?{...item,memoryConversions:{...item.memoryConversions,[char.id]:receipt}}:item)};
    });
    entry={...fresh,archives,updatedAt:receipt.convertedAt};
    tx.objectStore('story_theaters').put(entry);
   }catch(error){failure=error;tx.abort();}
  };
  storyRead.onsuccess=finish;charRead.onsuccess=finish;
 });
 if(palace){bm25Index.onNodesSaved(saved);notifyMemoryNodesChanged(char.id);}
 if(typeof window!=='undefined'&&fragments.length)window.dispatchEvent(new CustomEvent(MEMORY_AUTO_ARCHIVE_SYNC_EVENT,{detail:{charId:char.id,fragments}}));
 return {entry:updated,receipt};
}

export async function convertStoryArchiveToMemory(options:{
 entryId:string;archiveId:string;charId:string;date:string;userName:string;identityName:string;
 llm:LightLLMConfig;embedding?:EmbeddingConfig;remote?:RemoteVectorConfig;onProgress?:(text:string)=>void;
 automatic?:boolean;
}){
 const {entryId,archiveId,charId,date,llm,embedding,remote}=options;
 storyMemoryDate(date);
 const key=JSON.stringify([entryId,archiveId,charId]);
 if(running.has(key))throw new Error('这个事件盒正在转化，请稍候');
 running.add(key);
 try{
  const [stories,char]=await Promise.all([DB.getStoryTheaters(),DB.getCharacter(charId)]);
  const entry=stories.find(e=>e.id===entryId),archive=entry && storySummaryBoxes(entry.archives).find(box=>box.id===archiveId);
  if(!entry||!archive||!char||!entry.characterIds.includes(charId))throw new Error('找不到剧情事件盒或接收角色');
  if(entry.branch)throw new Error('分支剧情与角色记忆隔离，不能转化为角色记忆');
  if(archive.memoryConversions?.[charId])return {entry,receipt:archive.memoryConversions[charId],alreadyConverted:true};
  if(options.automatic&&(autoShareRecipient(entry)!==charId||archive.autoShareRecipientId!==charId||storyDateKey(archive.storyDate)!==date))throw new Error('自动写入设置或剧情日期已变更');
  const messages=storyArchiveExtractionMessages(archive,charId,date);
  if(!llm?.baseUrl||!llm.model)throw new Error('请先配置记忆副 API 或主 API');
  if(char.memoryPalaceEnabled&&(!embedding?.baseUrl||!embedding.model||!embedding.apiKey))throw new Error('该角色已启用记忆宫殿，请先完成向量 API 配置');
  options.onProgress?.('LLM 正在把事件盒整理为角色记忆…');
  const context=`目标角色：${char.name}。用户：${options.userName||'用户'}。用户在剧情中使用的身份：${options.identityName}。\n来源是剧情《${entry.title}》的第三人称事件盒，不是角色亲口说出的对话。只转换目标角色参与或明确知晓的事件；其他人物保持原名，不得把用户扮演的角色当成用户现实身份。保留重要因果和情绪，不补写摘要里没有的细节。\n这是剧情经历，不得记成现实发生的共同经历。程序会统一添加剧情来源标题，正文直接叙述经历，不重复写“在剧情《${entry.title}》中”。用户指定归档日期为 ${date}，日期由程序单独保存，正文不要重复该事件的年月日。摘要明确记录了实际发生时分时，仅用 HH:mm 表示该事件时间；未明确时分则省略，不推测。消息行首显示的 12:00 仅是归档日期的定位值，绝非事件实际发生时间。正文提及的其他有意义的日期（如约定、生日）仍应保留。不要用故事正文中的虚构日期覆盖指定归档日。`;
  const extracted=await extractMemoriesFromBuffer(messages,char.id,char.name,{...llm,deferPlateMaintenance:true},context,options.userName,[],[],undefined,true);
  if(extracted.noKnownEvents && !extracted.memories.length){
   const result=await commitStoryMemoryConversion(entry,archive,char,date,[],[],1,options.automatic);
   return {...result,alreadyConverted:false};
  }
  if(!extracted.memories.length||extracted.memories.some(node=>typeof node.content!=='string'||!node.content.trim()))throw new Error('没有提取出可用记忆，本事件盒未标记为已转化，可稍后重试');
  const timestamp=storyMemoryDate(date);
  const nodes=extracted.memories.map((node):MemoryNode=>({...node,charId:char.id,content:`【剧情《${entry.title}》的经历】${node.content}`,createdAt:timestamp,lastAccessedAt:Date.now(),pinnedUntil:null,relativeTimeAnchor:undefined,origin:'system'}));
  let result:Awaited<ReturnType<typeof commitStoryMemoryConversion>>|undefined;
  if(char.memoryPalaceEnabled){
   options.onProgress?.('正在写入记忆宫殿并关联神经链接…');
   // A similar incident on a different fictional date (or in the real timeline) is not a duplicate.
   const dedupAgainstIds=options.automatic?new Set(storySummaryBoxes(entry.archives).flatMap(box=>{
    const receipt=box.memoryConversions?.[charId];return receipt?.date===date?receipt.memoryIds:[];
   })):undefined;
   await vectorizeAndStore(nodes,embedding!,remote,{dedupAgainstIds,commit:async entries=>{result=await commitStoryMemoryConversion(entry,archive,char,date,nodes,entries,nodes.length-entries.length,options.automatic);}});
  }else{
   options.onProgress?.('正在写入神经链接记忆…');
   result=await commitStoryMemoryConversion(entry,archive,char,date,nodes,[],0,options.automatic);
  }
  return {...result!,alreadyConverted:false};
 }finally{running.delete(key);}
}

/** Only explicitly queued, dated boxes. Source receipts make partial failures retryable. */
export function pendingAutomaticStoryBoxes(entry:StoryTheaterEntry,batchId?:string){
 if(entry.branch)return [];
 const recipient=autoShareRecipient(entry);
 return recipient?storySummaryBoxes(entry.archives).filter(box=>(!batchId||box.batchId===batchId)&&box.autoShareRecipientId===recipient&&!box.memoryConversions?.[recipient]&&!!storyDateKey(box.storyDate)):[];
}

export async function shareAutomaticStoryBoxes(options:{entry:StoryTheaterEntry;batchId?:string;userName:string;identityName:string;llm:LightLLMConfig;embedding?:EmbeddingConfig;remote?:RemoteVectorConfig;onProgress?:(text:string)=>void}){
 let entry=options.entry,completed=0;
 if(entry.branch)return {entry,completed};
 const charId=autoShareRecipient(entry),boxes=pendingAutomaticStoryBoxes(entry,options.batchId);
 if(!charId||!boxes.length)return {entry,completed};
 let release:(()=>void)|undefined;
 try{
  release=acquireArchiveLock(entry.id,`auto-share:${entry.id}`,'正在自动写入角色记忆');
  for(const box of boxes){
   const result=await convertStoryArchiveToMemory({...options,entryId:entry.id,archiveId:box.id,charId,date:storyDateKey(box.storyDate),automatic:true,onProgress:text=>options.onProgress?.(`${completed+1}/${boxes.length} · ${text}`)});
   entry=result.entry;completed++;
  }
  return {entry,completed};
 }catch(error){
  console.warn('[StoryTheater] 自动转化事件盒失败',error);
  try{entry=(await DB.getStoryTheaters()).find(story=>story.id===entry.id)??entry;}
  catch(readError){console.warn('[StoryTheater] 自动转化失败后刷新剧情失败',readError);}
  return {entry,completed,error};
 }finally{release?.();}
}
