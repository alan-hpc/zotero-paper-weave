import { Block, Kind, ModelEndpoint, Project, ProviderName, Settings, Term, EXTRACTION_VERSION, canTranslate,automaticOriginalMatches } from './model';
import { Provider, RequestProgress, recordTranslation,TranslationProtectionError } from './provider';
import { render } from './render';
import { formatDuration, requestProgressText } from './progress';
import { CODEX_DEFAULT, PROVIDERS, PROVIDER_LABELS, resolveSettings } from './settings';
import { planProviders } from './routing';
import { applyGraphicRegions } from './graphics';
import { recognizeVision,activateVision,retryAuditedOriginal,retryLegacySplitDecimal,sourceNeedsVision,visionMatches,visionNeedsReview,visionTranslationKey,editVisionText,VisionImage,VisionMode } from './vision';
import {auditSource,pendingSourceAudit} from './sourceAudit';
import {completeAutomaticReview} from './automaticReview';
import {recoverFormulaImages} from './formulaRecovery';
import {formulaImagesMatch} from './formulaImages';
import {copyBytes} from './bytes';
import {applyProseGroups} from './proseGroups';
import {inlineMathPlan} from './mathPresentation';
import {visionRenderBlock} from './vision';
import {beginRetranslation,completeRetranslationBlock} from './retranslation';
import {SourcePreview,PreviewView} from './sourcePreview';

async function initialize() {
const host = (window as any).arguments[0];
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id)! as T;
const input = (id: string) => $<HTMLInputElement>(id);
const automaticVision=()=>input('vision-before-review').checked||input('source-audit-before-review').checked;
const area = (id: string) => $<HTMLTextAreaElement>(id);
let project: Project | null = null;
let selected: Block | undefined;
const paragraphFilters=['review','all','pending','editable','keep'] as const;
let paragraphFilter:typeof paragraphFilters[number]='all';
const sourceZooms=[['source-zoom-fit',100],['source-zoom-150',150],['source-zoom-200',200]] as const;
let shownVisionImages:{blockID:string;images:VisionImage[]}|undefined;
const visionDrafts=new Map<string,string>();
let busy = false;
let switching = false;
let dirty = false;
let revision = 0;
let saving = Promise.resolve();
let abort: AbortController | undefined;
let autosave: ReturnType<typeof setTimeout> | undefined;
let progressTimer: ReturnType<typeof setInterval> | undefined;
let started=0;
const requestStates = new Map<string,{state:RequestProgress;started:number}>();
let phaseKey='',phaseLabel='',phaseStarted=0;
const TRANSLATION_CONCURRENCY = 3;
let providerOrder:ProviderName[]=[...PROVIDERS];
let taskProvider:ProviderName|undefined;
let editingModel:ProviderName='codex',settingsShown=false;
let sourcePage=0,previewView:PreviewView|undefined;
const sourcePreview=new SourcePreview(async(project,pageIndex,signal)=>{
  if(typeof host.sourcePreview!=='function')throw new Error('请安装完整新版以启用原文整页预览；下方仍可查看提取文本。');
  return host.sourcePreview(host.item,project,pageIndex,signal);
},showSourcePreview);
const priorityActions=PROVIDERS.flatMap(name=>[`${name}-up`,`${name}-down`]);
const settingActions=[...priorityActions,...PROVIDERS.map(name=>`${name}-edit`),'save-settings','use-codex-proxy','delete-key','delete-codex-key','delete-deepseek-key'];
const actions = ['start','restart','terms-action','translate','repair-review','vision-recognize','vision-preview','vision-save','vision-apply','vision-restore','retranslate','import','export','save-edit','save-terms',...settingActions,'prefer-original'];
const profileIDs={codex:{base:'codex-base',model:'codex-model',key:'codex-key',status:'codex-key-status'},
  deepseek:{base:'deepseek-base',model:'deepseek-model',key:'deepseek-key',status:'deepseek-key-status'},
  custom:{base:'base',model:'model',key:'key',status:'key-status'}};
const status = (s: string, error = false) => { $('status').textContent = s; $('status').classList.toggle('error', error); };
function configured():boolean {
  return planProviders(host.settings(),(base,name)=>host.hasKey(base,name)?'saved-key-present':'').ready.length>0;
}
function showSourcePreview(view:PreviewView){
  previewView=view;sourcePage=view.pageIndex;
  $('source-page-label').textContent=`原文第 ${view.pageIndex+1} / ${project?.pages.length||1} 页`;
  $<HTMLButtonElement>('source-prev').disabled=!project||view.pageIndex<=0;
  $<HTMLButtonElement>('source-next').disabled=!project||view.pageIndex>=project.pages.length-1;
  const image=$<HTMLImageElement>('source-image'),highlights=$('source-highlights');
  highlights.replaceChildren();
  $('source-preview-status').textContent=view.loading?'正在本地载入原文…':view.error||'';
  image.hidden=!view.dataURL;
  if(view.error)($('source-text') as HTMLDetailsElement).open=true;
  if(!view.dataURL)return;
  for(const region of view.regions){
    const mark=document.createElement('div');mark.className='source-highlight';mark.setAttribute('aria-label','当前段落的原文位置');
    mark.style.cssText=`left:${region.left}%;top:${region.top}%;width:${region.width}%;height:${region.height}%`;
    highlights.append(mark);
  }
  const align=()=>{
    if(previewView!==view)return;
    const pane=$('source-viewport'),sheet=$('source-sheet'),region=view.regions[0];
    const sheetBox=sheet.getBoundingClientRect(),paneBox=pane.getBoundingClientRect();
    const top=sheetBox.top-paneBox.top+pane.scrollTop-pane.clientTop+(region?(region.top+region.height/2)/100*image.clientHeight:0)-pane.clientHeight*.4;
    const left=sheetBox.left-paneBox.left+pane.scrollLeft-pane.clientLeft+(region?(region.left+region.width/2)/100*image.clientWidth:0)-pane.clientWidth/2;
    pane.scrollTo({top:Math.max(0,top),left:Math.max(0,left),behavior:'instant'});
  };
  image.onload=align;
  if(image.getAttribute('src')!==view.dataURL)image.setAttribute('src',view.dataURL);
  if(image.complete&&image.naturalWidth)align();
}
for(const [id,delta]of [['source-prev',-1],['source-next',1]] as const)bind(id,()=>{
  if(!project||!selected)return;const page=sourcePage+delta;
  if(page>=0&&page<project.pages.length)void sourcePreview.show(project,selected,page);
});
for(const [id,percent] of sourceZooms)bind(id,()=>{
  if(!selected||switching)return;
  for(const [choice] of sourceZooms)$(choice).setAttribute('aria-pressed',String(choice===id));
  $('source-sheet').style.width=`${percent}%`;
  if(previewView?.dataURL)showSourcePreview(previewView);
});
const settingsPanel=$('settings-panel') as HTMLDetailsElement;
function closeSettings(){settingsPanel.open=false;}
for(const id of ['close-settings','settings-scrim'])bind(id,closeSettings);
settingsPanel.addEventListener('toggle',()=>{
  for(const id of ['app-header','paper-header','reading-workspace','action-dock'])$(id).inert=settingsPanel.open;
  if(settingsPanel.open)$('close-settings').focus();else $('settings-summary').focus();
});
settingsPanel.addEventListener('keydown',event=>{
  if(!settingsPanel.open)return;
  if(event.key==='Escape'){event.preventDefault();closeSettings();}
  if(event.key==='Tab'){
    const fields=[...$('settings-drawer').querySelectorAll<HTMLElement>('button,input,textarea,summary')]
      .filter(el=>!(el as HTMLInputElement).disabled&&el.getClientRects().length>0);
    const first=fields[0],last=fields.at(-1);
    if(event.shiftKey&&document.activeElement===first){event.preventDefault();last?.focus();}
    else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first?.focus();}
  }
});
function remapTextRanges<T extends {start:number;end:number}>(before:string,after:string,ranges:T[]=[]):T[]{
  let prefix=0;
  while(prefix<before.length&&prefix<after.length&&before[prefix]===after[prefix])prefix++;
  let suffix=0;
  while(suffix<before.length-prefix&&suffix<after.length-prefix&&
    before[before.length-1-suffix]===after[after.length-1-suffix])suffix++;
  const oldEnd=before.length-suffix,newEnd=after.length-suffix,delta=newEnd-oldEnd;
  return ranges.flatMap(range=>range.end<=prefix?[{...range}]:range.start>=oldEnd
    ?[{...range,start:range.start+delta,end:range.end+delta}]:[]);
}
function tickProgress() {
  $('progress-time').textContent=`本次任务用时 ${formatDuration(Date.now()-started)}`;
  const activeRequests=[...requestStates.entries()];
  $('request-detail').textContent=activeRequests.length
    ? `模型请求 ${activeRequests.length} 个 · ${activeRequests.map(([id,r])=>`${id}: ${requestProgressText(r.state,Date.now()-r.started)}`).join('；')}`
    : phaseLabel==='保留原文区域'?`本区域用时 ${formatDuration(Date.now()-phaseStarted)} · 每次最多 30 秒，失败重试一次`:'';
}
function phase(label:string,completed?:number,total?:number,unit='') {
  const key=`${label}:${completed}:${total}`;
  if(key!==phaseKey){phaseKey=key;phaseLabel=label;phaseStarted=Date.now();}
  const meter=$<HTMLProgressElement>('job-progress');
  if(total!==undefined && total>0){meter.max=total;meter.value=Math.min(completed||0,total);}
  else meter.removeAttribute('value');
  $('progress-detail').textContent=total!==undefined&&total>0?`${label} · 已完成 ${completed||0}/${total} ${unit}`:label;
}
const termProgress=(message:string,completed:number,total:number)=>{
  phase('识别术语',completed,total,'批');status(message);
};
function formSettings() {
  const profiles=Object.fromEntries(Object.entries(profileIDs).map(([name,ids])=>[name,{baseURL:input(ids.base).value.trim(),model:input(ids.model).value.trim()}])) as Record<ProviderName,ModelEndpoint>;
  const enabled=Object.fromEntries(PROVIDERS.map(name=>[name,input(`${name}-enabled`).checked])) as Record<ProviderName,boolean>;
  const primary=providerOrder.find(name=>enabled[name])||providerOrder[0];
  return resolveSettings({...profiles[primary],prompt:area('prompt').value,visionBeforeReview:input('vision-before-review').checked,
    sourceAuditBeforeReview:input('source-audit-before-review').checked,routing:{primary,order:[...providerOrder],enabled,autoFallback:input('auto-fallback').checked,...profiles}});
}
function showSettings() {
  const s=resolveSettings(host.settings());providerOrder=[...s.routing.order];
  if(!settingsShown){editingModel=providerOrder.find(name=>s.routing.enabled[name]&&s.routing[name].model)||providerOrder[0];settingsShown=true;}
  input('auto-fallback').checked=s.routing.autoFallback;area('prompt').value=s.prompt;
  input('vision-before-review').checked=s.visionBeforeReview===true;
  input('source-audit-before-review').checked=s.sourceAuditBeforeReview===true;
  for(const name of PROVIDERS){
    const ids=profileIDs[name];input(ids.base).value=s.routing[name].baseURL;input(ids.model).value=s.routing[name].model;
    input(`${name}-enabled`).checked=s.routing.enabled[name];
  }
  configurationView();
}
function configurationView(){
  for(const [index,name] of providerOrder.entries()){
    const root=$('provider-list'),card=$(`${name}-profile`);
    if(root.children[index]!==card)root.insertBefore(card,root.children[index]||null);
    $(`${name}-priority`).textContent=`优先级 ${index+1}`;
    $(`${name}-fields`).hidden=name!==editingModel;
    card.classList.toggle('active',name===editingModel);
    $(`${name}-description`).textContent=input(profileIDs[name].model).value.trim()||'未配置';
    input(`${name}-up`).disabled=busy||switching||index===0;
    input(`${name}-down`).disabled=busy||switching||index===providerOrder.length-1;
  }
  for(const [name,ids] of Object.entries(profileIDs)){
    try{
      const has=host.hasKey(input(ids.base).value,name);
      input(ids.key).placeholder=has?'已保存；留空保留现有 Key':'输入 Key；本地无密钥服务可留空';
      $(ids.status).textContent=has?'此端点已保存 Key':'此端点未保存 Key';
    }catch{$(ids.status).textContent='此端点尚未配置';}
  }
  const plan=planProviders(formSettings(),(base,name)=>{
    const key=input(profileIDs[name].key).value.trim();
    return key|| (host.hasKey(base,name)?'saved-key-present':'');
  });
  $('model-summary').textContent=plan.ready.length?`${PROVIDER_LABELS[plan.ready[0].name]} · ${plan.ready[0].settings.model}${plan.ready.length>1?` · ${plan.ready.length-1} 项备用`:''}`:'尚无可用模型';
  $('fallback-status').textContent=(plan.ready.length?`调用顺序：${plan.ready.map(p=>PROVIDER_LABELS[p.name]).join(' → ')}`:'尚无可调用服务')+
    (plan.skipped.length?`；已跳过：${plan.skipped.map(p=>`${PROVIDER_LABELS[p.name]}（${p.reason}）`).join('、')}`:'');
}
async function persistSettings(remove?:ProviderName) {
  const settings=formSettings();
  const keys=Object.fromEntries(Object.entries(profileIDs).map(([name,ids])=>[name,input(ids.key).value.trim()]));
  await host.saveSettings(settings,keys,remove||false);
  for(const ids of Object.values(profileIDs))input(ids.key).value='';
  showSettings();
  return settings;
}
async function provider(signal: AbortSignal) {
  phase('准备模型设置');status('正在检查模型设置…');
  const saved = await persistSettings(),routing=saved.routing;
  const plan=planProviders(saved,(base,name)=>host.apiKey(base,name));
  if(!plan.ready.length){
    ($('settings-panel') as HTMLDetailsElement).open=true;
    throw new Error('没有可调用的模型服务。请至少启用一项并填写地址、模型和 API Key；本机无密钥服务可留空 Key。');
  }
  const activeIndex=taskProvider?plan.ready.findIndex(p=>p.name===taskProvider):-1;
  const [first,...remaining]=plan.ready.slice(Math.max(0,activeIndex)),settings=first.settings;
  taskProvider=first.name;
  $('provider-status').textContent=`当前模型：${PROVIDER_LABELS[first.name]} · ${settings.model}`;
  return { client: new Provider(settings, first.key, signal,(request,requestId='request')=>{
    if(request){
      const previous=requestStates.get(requestId);
      requestStates.set(requestId,{state:request,started:previous&&previous.state.provider===request.provider&&previous.state.phase===request.phase&&previous.state.attempt===request.attempt?previous.started:Date.now()});
    } else requestStates.delete(requestId);
    tickProgress();
  },{name:first.name,fallbacks:routing.autoFallback?remaining:[],
    onRecoveryProgress:async(id,recovery)=>{const b=project!.blocks.find(b=>b.id===id);if(!b)throw new Error('恢复段落已不存在。');b.translationRecovery=recovery;revision++;dirty=true;await save();},
    onFallback:(from,to)=>{taskProvider=to;$('provider-status').textContent=`${from?PROVIDER_LABELS[from]:'前一服务'}额度耗尽，已按优先级切换到 ${PROVIDER_LABELS[to]}；本次任务后续请求使用 ${PROVIDER_LABELS[to]}。`;}
  }), settings };
}
const labels: Record<Kind,string> = { body:'正文', heading:'标题', figure:'图', caption:'图注 / 表注', table:'表格', math:'公式', code:'代码', reference:'参考文献', keep:'保留英文' };
const regionKinds=Object.keys(labels) as Kind[];
const needsReview=visionNeedsReview;
function reviewDetails(blocks:Block[]){
  return blocks.slice(0,3).map(b=>{
    const reasons=b.vision?.status==='review'&&project&&visionMatches(project,b)?b.vision.issues.join('；'):
      b.sourceRepairReason||inlineMathPlan(visionRenderBlock(b)).latexIssues.join('；')|| (b.translationFailure?'译文保护校验未通过':'公式边界或译文对应需要核对');
    return `${b.id}：${reasons.slice(0,140)}`;
  }).join('；');
}
function translationFailureText(b:Block){
  const f=b.translationFailure!,r=f.recovery,progress=b.translationRecovery;
  const detail=r?`第 ${r.part}/${r.total} 句组${r.sentence?`的第 ${r.sentence.index}/${r.sentence.total} 句`:''}：${r.issues.join('；')}。`:`缺少 ${f.missing}、重复 ${f.repeated}、未知 ${f.unknown}。`;
  return `译文保护校验未通过，${detail}${progress?`已保存 ${progress.completed.length}/${progress.total} 句组${progress.sentence?`，当前句组 ${progress.sentence.completed.length}/${progress.sentence.total} 句`:''}，可继续剩余部分。`:''}旧译文保留。`+
    (b.vision?.active&&project&&visionMatches(project,b)?'图片识别已采用，无需重复识别；可继续翻译或修订本段。':'可用图片识别恢复或手动修订。');
}
async function rememberProtectionFailure(block:Block,error:TranslationProtectionError){
  block.translationFailure={kind:'protection',missing:error.audit.missing.length,repeated:error.audit.repeated.length,unknown:error.audit.unknown.length,at:new Date().toISOString(),
    ...(error.recovery?{recovery:{...error.recovery,issues:error.recovery.issues.slice(0,20).map(s=>s.slice(0,300))}}:{})};
  revision++;dirty=true;await save();
}
function updateControls() {
  const locked=busy||switching;
  document.body.classList.toggle('busy', locked);
  for (const id of actions) ($<HTMLButtonElement>(id)).disabled = locked || (!project && !settingActions.includes(id));
  for(const filter of paragraphFilters)$<HTMLButtonElement>('filter-'+filter).disabled=locked||!project;
  for(const [id] of sourceZooms)$<HTMLButtonElement>(id).disabled=!selected||switching;
  ($<HTMLButtonElement>('cancel')).disabled = !busy;
  const settingFields=[...PROVIDERS.map(name=>`${name}-enabled`),'auto-fallback','vision-before-review','source-audit-before-review','prompt',...Object.values(profileIDs).flatMap(ids=>[ids.base,ids.model,ids.key])];
  for (const id of ['translation','terms','make-preferred',...settingFields]) (input(id)).disabled = locked || (!project && !settingFields.includes(id));
  configurationView();
  area('translation').disabled = locked || !selected || !canTranslate(selected);
  $('kind-control').hidden=!selected;
  $('kind-label').textContent=selected?labels[selected.kind]:'';
  for(const kind of regionKinds){
    const option=$<HTMLButtonElement>('kind-'+kind);
    option.setAttribute('aria-pressed',String(selected?.kind===kind));
    option.disabled=locked||!selected;
  }
  $<HTMLButtonElement>('save-edit').disabled=locked||!selected||!canTranslate(selected);
  $<HTMLButtonElement>('retranslate').disabled = locked || !selected || !canTranslate(selected);
  $<HTMLButtonElement>('vision-recognize').disabled=locked||!selected||!canTranslate(selected)||!!selected.frontMatter;
  $<HTMLButtonElement>('vision-preview').disabled=locked||!selected;
  $<HTMLButtonElement>('vision-apply').disabled=locked||!selected||!project||!visionMatches(project,selected)||!['body','heading'].includes(selected.vision!.kind);
  $<HTMLButtonElement>('vision-restore').disabled=locked||!selected?.vision?.active;
  $<HTMLButtonElement>('vision-save').disabled=locked||!selected?.vision;
  area('vision-text').disabled=locked||!selected?.vision;
}
function paragraphNeedsReview(p:Project,b:Block):boolean {
  if(!canTranslate(b))return false;
  if(b.edited)return inlineMathPlan(visionRenderBlock(b)).needsReview;
  return automaticOriginalMatches(p,b)||needsReview(b)||
    (b.vision?.status==='review'&&!b.vision.active&&visionMatches(p,b));
}
function list(syncSelection=false) {
  const root = $('block-list');
  const focused=document.activeElement?.getAttribute('data-block-id');
  root.replaceChildren();
  const p=project;
  if(!p)return;
  const rows=p.blocks.map(block=>({block,editable:canTranslate(block),preserved:automaticOriginalMatches(p,block),review:paragraphNeedsReview(p,block)}));
  const translatable=rows.filter(row=>row.editable);
  const translated=translatable.filter(row=>row.block.translation.trim()&&!row.preserved).length;
  const preserved=translatable.filter(row=>row.preserved).length;
  $('project-summary').textContent = `正文已处理 ${translated+preserved}/${translatable.length} 段 · 译文 ${translated} 段 · 自动保留原文 ${preserved} 段 · 图表等原文 ${p.blocks.length-translatable.length} 个区域`;
  const inlineCount=p.blocks.reduce((n,b)=>n+(b.frontMatter&&b.kind==='keep'?0:b.mathSpans?.length||0),0),displayCount=p.blocks.filter(b=>b.kind==='math').length;
  const reviewRows=rows.filter(row=>row.review);
  $('math-summary').textContent=`数学表达：行内 ${inlineCount} 处、独立公式 ${displayCount} 处 · ${reviewRows.length} 段待复核 · 已自动保留原文 ${preserved} 段`;
  $('review-count').textContent=String(reviewRows.length);
  for(const filter of paragraphFilters)$('filter-'+filter).setAttribute('aria-pressed',String(filter===paragraphFilter));
  const prioritized=[...reviewRows.filter(row=>!row.preserved),...reviewRows.filter(row=>row.preserved)];
  const ordered=[...prioritized,...rows.filter(row=>!row.review)];
  const visible=ordered.filter(row=>paragraphFilter==='all'||paragraphFilter==='review'&&row.review||
    paragraphFilter==='pending'&&row.editable&&!row.preserved&&!row.block.translation.trim()||
    paragraphFilter==='editable'&&row.editable||paragraphFilter==='keep'&&!row.editable);
  const empty=$('block-list-empty');
  empty.hidden=visible.length>0;
  empty.textContent=paragraphFilter==='review'?'没有需要复核的段落。':'此筛选下没有段落。';
  if(syncSelection)showSelection((visible.find(row=>row.block.id===selected?.id)||visible[0])?.block,false);
  for (const {block:b,editable,preserved,review} of visible) {
    const button = document.createElement('button');
    button.type='button';
    button.setAttribute('data-block-id',b.id);
    button.classList.toggle('current', b.id === selected?.id);
    if(b.id===selected?.id)button.setAttribute('aria-current','true');
    const meta = document.createElement('span'); meta.className = 'block-meta';
    const state=preserved?'保留原文 · 可复核':b.translationFailure?'保护校验待恢复':review?'待复核':formulaImagesMatch(p,b)?'中文已核验，原公式嵌入':b.edited?'已修订':b.translation?'已翻译':'待翻译';
    meta.textContent = `${b.id} · p.${b.rects[0]?.[0]+1} · ${b.proseGroupAnchor?'已合并到 '+b.proseGroupAnchor:b.proseGroup?'组合正文':b.originalGraphic?(b.originalGraphic.family==='algorithm'?'算法区域（整组保留）':'图表区域（整组保留）'):b.frontMatter&&b.kind==='keep'?'作者信息（仅左侧）':labels[b.kind]} · ${editable ? state : b.proseGroupAnchor?'旧译文保留':'原文'}${b.vision?.active?' · 图片识别已采用':''}${b.translationRecovery?' · 恢复进度 '+b.translationRecovery.completed.length+'/'+b.translationRecovery.total:''}`;
    if(b.formulaProgress)meta.textContent+=` · 公式核验 ${b.formulaProgress.approved.length}/${b.mathSpans?.length||0}`;
    const excerpt = document.createElement('span'); excerpt.textContent = b.source.slice(0,90) || '[PDF 图形区域]';
    button.append(meta, excerpt); button.addEventListener('click', () => select(b)); root.appendChild(button);
    if(b.id===focused)button.focus({preventScroll:true});
    if(syncSelection&&b.id===selected?.id)button.scrollIntoView?.({block:'nearest'});
  }
}
function showSelection(block: Block|undefined,follow=true) {
  const previousID=selected?.id;
  selected = block;
  if(previousID!==block?.id)$<HTMLDetailsElement>('kind-control').open=false;
  if(!block){
    if(previousID)sourcePreview.cancel();
    previewView=undefined;sourcePage=0;
    $('source-page-label').textContent='原文预览';
    $('source-preview-status').textContent='选择段落后定位对应原文。';
    $('source-image').hidden=true;
    $('source-highlights').replaceChildren();
    input('source-prev').disabled=input('source-next').disabled=true;
    $('block-title').textContent='请选择段落';
    area('source').value=area('translation').value='';
    $('edit-status').textContent='';
    showVision();
    return;
  }
  if(follow||previousID!==block.id)void sourcePreview.show(project!,block);
  $('block-title').textContent = `${block.id} · 源页 ${block.rects.map(r => r[0]+1).filter((p,i,a) => a.indexOf(p) === i).join(', ')}`;
  area('source').value = block.proseGroup?.source||block.source;
  area('translation').value = block.translation;
  showVision(block);
  $('edit-status').textContent = automaticOriginalMatches(project!,block)?`自动复查已完成，本段在 PDF 中保留原文，无需确认。${block.automaticOriginal!.reason} 已有中文保留，可随时修订或重译。`:block.originalGraphic?'本段已包含在完整原文区域中，不会重复翻译或输出；旧译文仍保留。可手动改为正文以单独翻译。':block.translationFailure?translationFailureText(block):block.sourceRepairReason|| (block.frontMatter&&block.kind==='keep'?'作者信息仅保留在左侧原页，不参与翻译；已有译文缓存保留。':needsReview(block) ? '生成 PDF 时自动检查本段；识别无法确认时保留原文，无需逐段确认。' : block.edited ? '人工修订会保留' : '');
}
function select(block:Block) {
  showSelection(block);
  list();updateControls();
}
function showVision(block?:Block){
  const v=block?.vision;
  area('vision-text').value=(block?visionDrafts.get(block.id):undefined)??v?.sourceText??'';
  $('vision-result').hidden=!v;
  $('vision-status').textContent=v&&block?`${v.model} · ${v.active?'已采用':'识别候选'}${v.manuallyEdited?' · 识别原文已人工修订':''} · ${project&&visionMatches(project,block)?automaticOriginalMatches(project,block)?'自动处理完成，本段保留原文':v.status==='ready'?'结构校验通过':'待自动复查':'原文已变化，将重新识别'}${v.issues.length?' · '+v.issues.join('；'):''}`:'尚未识别；本操作会把当前段落截图发送到当前选定的模型。';
  const root=$('vision-images');root.replaceChildren();
  if(block&&shownVisionImages?.blockID===block.id)for(const picture of shownVisionImages.images){
    const img=document.createElement('img');img.setAttribute('src',picture.dataURL);img.setAttribute('alt',`原文第 ${picture.pageIndex+1} 页目标区域`);img.setAttribute('style','max-width:100%;height:auto;border:1px solid #dce2e5;margin:8px 0;');root.append(img);
  }
}
function refresh() {
  if (!project) return;
  $('restart').textContent=project.retranslation?'继续重译并生成 PDF':'重新翻译并生成 PDF';
  area('terms').value = project.terms.map(t => t.source).join('\n');
  $('terms-action').textContent = project.terminologyReady ? '重新识别术语（覆盖词表）' :
    project.terminologyBatches?.length ? `继续识别术语（已保存 ${project.terminologyBatches.length} 批）` : '识别本文术语';
  list(true);updateControls();
}
async function save() {
  clearTimeout(autosave);
  if (!project) return;
  // Serialize each snapshot, so an older save can never overwrite a newer edit.
  const snapshot = JSON.parse(JSON.stringify(project));
  const snapshotRevision = revision;
  const work = saving.catch(() => {}).then(() => host.saveProject(snapshot));
  saving = work;
  await work;
  if (revision === snapshotRevision) { dirty = false; $('edit-status').textContent = '已保存到本机'; }
}
function changed() {
  revision++;
  dirty = true; $('edit-status').textContent = '正在保存…';
  clearTimeout(autosave); autosave = setTimeout(() => { void save().catch(e => status(e.message,true)); }, 500);
}
async function run(job: (signal: AbortSignal) => Promise<void>) {
  if (busy||switching) return;
  busy = true; abort = new AbortController();
  started=Date.now();taskProvider=undefined;requestStates.clear();phase('准备任务');status('正在准备任务…');
  $('provider-status').textContent='本次任务尚未请求模型。';
  $('task-progress').setAttribute('data-busy','true');tickProgress();
  progressTimer=setInterval(tickProgress,1000);
  updateControls();
  let release: (() => void) | undefined;
  try {
    release = host.acquire(host.item);
    await save();
    await job(abort.signal);
  } catch (e: any) {
    status(e.name === 'AbortError' ? '已取消。已完成段落已保存，可继续翻译。' : e.message || '操作失败。', e.name !== 'AbortError');
  } finally {
    release?.();busy=false;abort=undefined;requestStates.clear();
    clearInterval(progressTimer);progressTimer=undefined;tickProgress();
    $('task-progress').setAttribute('data-busy','false');refresh();
  }
}
function bind(id: string, fn: () => void | Promise<void>) {
  $(id).addEventListener('click', () => { Promise.resolve().then(fn).catch(e => status(e.message,true)); });
}
bind('save-settings', async () => { await persistSettings(); if(configured())($('settings-panel') as HTMLDetailsElement).open=false;status('模型设置已保存。'); });
bind('use-codex-proxy',()=>{
  const ids=profileIDs[editingModel];
  input(ids.base).value=CODEX_DEFAULT.baseURL;input(ids.model).value=CODEX_DEFAULT.model;input(ids.key).value='';
  input(`${editingModel}-enabled`).checked=true;configurationView();
  status(`已填入 ${PROVIDER_LABELS[editingModel]}。请保持本机代理运行，再保存设置。`);
});
bind('delete-key', async () => { await persistSettings('custom'); status('已删除模型 3 在此地址的 Key。'); });
bind('delete-codex-key', async () => { await persistSettings('codex'); status('已删除模型 1 在此地址的 Key。'); });
bind('delete-deepseek-key', async () => { await persistSettings('deepseek'); status('已删除模型 2 在此地址的 Key。'); });
bind('save-edit', async () => {
  await save(); list(true);updateControls();
  status(selected&&project&&paragraphNeedsReview(project,selected)?`${selected.id} 的修订已保存。公式仍缺少可靠对应，当前导出会保留原文。`:
    '修订已保存；点击「翻译并生成 PDF」可更新阅读副本。');
});
bind('cancel', () => { abort?.abort(); status('正在取消当前任务；已保存的译文会保留…'); });
async function identifyTerms(client: Provider) {
  const saved=project!.terminologyBatches || [];
  const terms=await client.terms(project!.blocks,termProgress,saved,async(batches)=>{
    project!.terminologyBatches=batches;
    const merged=new Map<string,Term>();
    for(const batch of batches)for(const term of batch.terms)merged.set(term.source,term);
    project!.terms=[...merged.values()].sort((a,b)=>a.source.localeCompare(b.source));
    await save();
  });
  project!.terms=terms;
  project!.terminologyReady=true;
  await save();
}
bind('terms-action', () => run(async signal => {
  const { client } = await provider(signal);
  if(project!.terminologyReady){
    project!.terminologyReady=false;project!.terms=[];project!.terminologyBatches=[];await save();
  }
  await identifyTerms(client);
  status(`已识别 ${project!.terms.length} 个本文术语，可展开词表修改。`);
  ($('terms-panel') as HTMLDetailsElement).open = true;
}));
bind('save-terms', async () => {
  if (!project) return;
  const terms = [...new Set(area('terms').value.split('\n').map(s => s.trim()).filter(Boolean))];
  project.terms = terms.map(source => ({ source, reason: '用户词表' }));
  project.terminologyReady = true; await save(); status(`已保存 ${terms.length} 个术语。`);
});
async function translateRemaining(client: Provider, settings: Settings, signal: AbortSignal,reviewOnly=false,onlyIDs?:Set<string>) {
  if (!project!.terminologyReady) {
    await identifyTerms(client);
  }
  const forced=project!.retranslation?new Set(project!.retranslation.pending):undefined;
  const pending = project!.blocks.filter(b => canTranslate(b) && !automaticOriginalMatches(project!,b) && (!onlyIDs||onlyIDs.has(b.id))&&
    (reviewOnly?needsReview(b)&&!b.edited:forced?.has(b.id)&&!b.edited||!b.translation.trim()));
  const total=reviewOnly?pending.length:forced?project!.retranslation!.total:project!.blocks.filter(canTranslate).length;
  const initial=total-pending.length;
  phase('逐段翻译',initial,total,'段');
  const concurrency=Math.min(TRANSLATION_CONCURRENCY,pending.length);
  let next=0,completed=initial,failed=false,firstError:any;
  const active=new Set<string>();
  const paragraphFailures=new Map<string,string>();
  const updateProgress=()=>{
    phase('逐段翻译',completed,total,'段');
    status(`并行翻译 ${active.size}/${concurrency} · 已完成 ${completed}/${total} 段${paragraphFailures.size?` · ${paragraphFailures.size} 段待重试`:''}${active.size?` · 正在处理 ${[...active].join('、')}`:''}`);
  };
  const worker=async()=>{
    while(!failed){
      try { signal.throwIfAborted(); }
      catch(error) { if(!failed){failed=true;firstError=error;} return; }
      const index=next++;
      if(index>=pending.length)return;
      const block=pending[index];
      active.add(block.id);updateProgress();
      try {
        const translation=await client.translate(block,project!);
        recordTranslation(block,translation,settings);
        completeRetranslationBlock(project!,block.id);
        revision++;dirty=true;
        await save();
        completed++;list();
      } catch(error:any) {
        if(error instanceof TranslationProtectionError){
          paragraphFailures.set(block.id,error.message);
          try{await rememberProtectionFailure(block,error);}catch(saveError){if(!failed){failed=true;firstError=saveError;}}
        }
        else {
          if(!failed){failed=true;firstError=error;}
          if(error?.name!=='AbortError')status(`${block.id} 翻译失败；正在保存其他已完成段落…`,true);
        }
      } finally {
        active.delete(block.id);updateProgress();
      }
    }
  };
  await Promise.all(Array.from({length:concurrency},()=>worker()));
  if(failed)throw firstError;
  if(paragraphFailures.size){
    const recognized=[...paragraphFailures.keys()].some(id=>{const b=project!.blocks.find(b=>b.id===id)!;return b.vision?.active&&visionMatches(project!,b);});
    const details=[...paragraphFailures.values()].slice(0,2).map(s=>s.split('。')[0]).join('；');
    throw Object.assign(new Error(`已保存 ${completed}/${total} 段；${[...paragraphFailures.keys()].join('、')} 共 ${paragraphFailures.size} 段保护标记校验未通过，译文未覆盖。${details}。其他段落已处理完；${recognized?'已采用图片识别的段落是译文校验失败，无需重复识别；可重新翻译或修订。':'可对失败段使用图片识别或修订后继续。'}本次未生成 PDF。`),{code:'PW_PROTECTION_BATCH',blockIDs:[...paragraphFailures.keys()]});
  }
  if(pending.length===0)updateProgress();
  else phase('逐段翻译',completed,total,'段');
  if (pending.length) {
    status(`翻译完成，共 ${pending.length} 段。可逐段修订，或生成 PDF。`);
  } else {
    status('所有正文段落均已有译文。');
  }
}
bind('translate', () => run(async signal => {
  const { client, settings } = await provider(signal);
  await translateRemaining(client, settings, signal);
}));
async function repairReview(signal:AbortSignal,onlyIDs?:Set<string>){
  if(automaticVision()){
    const candidates=project!.blocks.filter(b=>canTranslate(b)&&(!onlyIDs||onlyIDs.has(b.id))&&visionNeedsReview(b)&&!b.edited&&
      (!automaticOriginalMatches(project!,b)||b.automaticOriginal!.recoveryVersion!==2||retryLegacySplitDecimal(project!,b)||retryAuditedOriginal(b)));
    if(!candidates.length)return;
    const vision=await visionClient(signal);
    let translation:Awaited<ReturnType<typeof provider>>|undefined;
    for(const [index,b]of candidates.entries()){
      phase('自动检查与恢复',index,candidates.length,'段');
      await completeAutomaticReview(project!,b,{
        model:vision.settings.model,
        recoverFormulas:async mode=>{
          try{return await recoverFormulaImages(vision.client,vision.settings,project!,b,
            mode=>host.visionImages(host.item,project,b.id,signal,(s:string)=>status(`${b.id} · ${s}`),mode),signal,
            async()=>{revision++;dirty=true;await save();},status,mode==='reuse');}
          catch(error:any){if(error?.status===400&&error?.code==='unsupported_task')throw new Error('当前图片代理尚不支持中文与原公式核验，请更新并重启 alpha.50 配套代理后继续，已有进度已保留。');throw error;}
        },
        recognize:mode=>recognizeBlock(b,vision,signal,mode),
        save:async()=>{revision++;dirty=true;await save();},
        translate:async()=>{
          translation ||= await provider(signal);
          try{recordTranslation(b,await translation.client.translate(b,project!),translation.settings);}
          catch(error){if(error instanceof TranslationProtectionError)await rememberProtectionFailure(b,error);throw error;}
          revision++;dirty=true;await save();
        }
      },signal);
      if(project!.retranslation?.pending.includes(b.id)&&(!visionNeedsReview(b)||automaticOriginalMatches(project!,b))){
        completeRetranslationBlock(project!,b.id);revision++;dirty=true;await save();
      }
    }
    list();status('自动检查与恢复已完成；可复用的中文已保留，复杂公式可按原貌嵌入，无需人工确认。');return;
  }
  if(!project!.blocks.some(b=>canTranslate(b)&&(!onlyIDs||onlyIDs.has(b.id))&&needsReview(b)&&!b.edited))return;
  const {client,settings}=await provider(signal);
  await translateRemaining(client,settings,signal,true,onlyIDs);
}
bind('repair-review',()=>run(repairReview));
async function visionClient(signal:AbortSignal){
  const saved=await persistSettings(),plan=planProviders(saved,(base,name)=>host.apiKey(base,name));
  const chosen=plan.ready.find(p=>p.name===taskProvider)||plan.ready[0];
  if(!chosen)throw new Error('没有可调用的图片识别模型。请启用模型并填写地址、模型名称及所需 Key。');
  const {name,settings:profile,key}=chosen;
  if(/^(?:deepseek-(?:chat|reasoner)|gpt-3\.5(?:-.*)?)$/iu.test(profile.model))
    throw new Error(`当前模型 ${profile.model} 不支持图片输入。请在模型设置中选择支持图片的模型；本次未上传截图。`);
  const settings={...profile,prompt:''};
  taskProvider=name;
  $('provider-status').textContent=`图片识别：${PROVIDER_LABELS[name]} · ${profile.model} · 跟随当前模型，仅发送目标段落截图，不跨服务回退`;
  const client=new Provider(settings,key,signal,(request,id='图片识别')=>{
    if(request){const previous=requestStates.get(id);requestStates.set(id,{state:request,started:previous&&previous.state.phase===request.phase&&previous.state.attempt===request.attempt?previous.started:Date.now()});}
    else requestStates.delete(id);tickProgress();
  },{name});
  return {client,settings};
}
async function recognizeBlock(block:Block,vision:Awaited<ReturnType<typeof visionClient>>,signal:AbortSignal,mode:VisionMode='paragraph'){
  if(typeof host.visionImages!=='function')throw new Error('当前插件组件未完整更新，请安装新版并重启 Zotero。');
  status(`正在准备 ${block.id} 的原文截图…`);
  const images=await host.visionImages(host.item,project,block.id,signal,(s:string)=>status(`${block.id} · ${s}`),mode);
  signal.throwIfAborted();
  let result;
  try{result=await recognizeVision(vision.client,vision.settings,project!,block,images,signal,mode);}
  catch(error:any){if(error?.code==='PW_MODEL_RESPONSE_INVALID')throw Object.assign(new Error(error.message),{code:'PW_VISION_INVALID',imageFingerprints:images.map((i:VisionImage)=>i.fingerprint)});throw error;}
  signal.throwIfAborted();
  if(block.vision&&block.vision.cacheKey!==result.cacheKey)block.visionHistory=[...(block.visionHistory||[]),block.vision].slice(-3);
  block.vision=result;revision++;dirty=true;await save();
  if(selected?.id===block.id){shownVisionImages={blockID:block.id,images};showVision(block);}
  list();return result;
}
bind('vision-recognize',()=>{const b=selected;return run(async signal=>{
  if(!b||!canTranslate(b))return;
  if(visionDrafts.has(b.id))throw new Error('请先保存识别原文的修订，再重新识别图片。');
  phase('识别所选原文图片');const client=await visionClient(signal);await recognizeBlock(b,client,signal);
  ($('vision-panel') as HTMLDetailsElement).open=true;
  status(b.vision!.status==='ready'?'图片识别已保存，主按钮会自动处理；也可按需修订或采用当前识别后重译本段。':'识别候选已保存，主按钮会继续自动复查，无需逐项确认；旧译文未改动。');
});});
bind('vision-preview',()=>{const b=selected;return run(async signal=>{
  if(!b)return;
  const images=await host.visionImages(host.item,project,b.id,signal,(s:string)=>status(s));
  shownVisionImages={blockID:b.id,images};if(selected?.id===b.id)showVision(b);($('vision-panel') as HTMLDetailsElement).open=true;status(`${b.id} 原文截图已载入，未请求模型。`);
});});
bind('vision-save',()=>{const b=selected,text=area('vision-text').value;return run(async()=>{
  if(!b)return;editVisionText(project!,b,text);revision++;dirty=true;await save();visionDrafts.delete(b.id);if(selected?.id===b.id)select(b);status(`${b.id} 识别原文修订已保存；原始识别和本地提取仍保留，可继续自动处理或采用当前识别。`);
});});
bind('vision-apply',()=>{const b=selected,text=area('vision-text').value;return run(async()=>{
  if(!b)return;
  if(text!==b.vision?.sourceText)editVisionText(project!,b,text);
  activateVision(project!,b,true);revision++;dirty=true;await save();visionDrafts.delete(b.id);if(selected?.id===b.id)select(b);status(`${b.id} 已采用图片识别；原始提取及已有译文保留。请按需修订或重译本段。`);
});});
bind('vision-restore',()=>{const b=selected;return run(async()=>{
  if(!b?.vision)return;
  b.vision.active=false;
  delete b.automaticOriginal;
  if(b.translationVisionKey){b.translationNeedsRefresh=true;b.sourceRepairReason='已恢复本地原文识别，当前译文需复核或重译。';}
  revision++;dirty=true;await save();if(selected?.id===b.id)select(b);status(`${b.id} 已恢复本地提取的原文。图片识别记录和已有译文均保留。`);
});});
bind('retranslate', () => run(async signal => {
  const block=selected;if (!block || !canTranslate(block)) return;
  const { client, settings } = await provider(signal);
  status(`正在重新翻译 ${block.id}…`);
  phase('重新翻译所选段落',0,1,'段');
  try{recordTranslation(block, await client.translate(block,project!),settings);}
  catch(error){if(error instanceof TranslationProtectionError)await rememberProtectionFailure(block,error);throw error;}
  await save(); status(`${block.id} 已重新翻译并保存。`);
}));
async function generatePDF(signal: AbortSignal) {
  const mathReview=new Set<string>(),shownText=new Set<string>();
  phase('准备 PDF 排版');
  status('正在准备 PDF 排版…');
  const clone=(value:Uint8Array|ArrayBuffer,target:object)=>host.cloneBytes(value,target);
  const bytes = copyBytes(await host.sourceBytes(host.item,project),clone);
  const font = copyBytes(await host.fontBytes(),clone);
  const monoFont = copyBytes(await host.monoFontBytes(),clone);
  const output = await render(project!, bytes, font, false, signal,message=>{
    const step=message.match(/^(60\/40 逐页排译) (\d+)\/(\d+)/);
    if(step)phase(step[1],Number(step[2])-1,Number(step[3]),'页');else phase('写入 PDF');
    status(message);
  },{monoFontBytes:monoFont,onPlacement:p=>{
    if(p.mathReview)mathReview.add(p.blockID);
    if(p.kind==='text')shownText.add(p.blockID);
  }});
  signal.throwIfAborted();
  for(const b of project!.blocks){
    if(mathReview.has(b.id))b.translationNeedsRefresh=true;
    else if(b.edited&&shownText.has(b.id)&&!b.sourceRepairReason)b.translationNeedsRefresh=false;
  }
  const layoutRepair=[...mathReview].filter(id=>{const b=project!.blocks.find(b=>b.id===id)!;return !b.edited&&!automaticOriginalMatches(project!,b);});
  if(automaticVision()&&layoutRepair.length){
    revision++;dirty=true;await save();
    throw Object.assign(new Error('排版检查发现可自动恢复的公式区域，正在继续修复。'),{code:'PW_RENDER_REPAIR',blockIDs:layoutRepair});
  }
  phase('保存 Zotero 附件');status('PDF 排版完成，正在保存并打开附件…');
  const result = await host.attachPDF(host.item,project,output,input('make-preferred').checked);
  const preserved=project!.blocks.filter(b=>!b.originalGraphic&&!b.proseGroupAnchor&&automaticOriginalMatches(project!,b));
  const hybrid=project!.blocks.filter(b=>formulaImagesMatch(project!,b));
  status([
    result.preferredSet?'已生成双语 PDF，并已设为优先打开的附件。':'已生成双语 PDF。',
    mathReview.size?`${mathReview.size} 段公式仍未确认，本次保留原文（${[...mathReview].join('、')}）。`:'',
    preserved.length?`自动复查后 ${preserved.length} 段保留原文图像，无需逐段确认。`:'',
    hybrid.length?`${hybrid.length} 段保留中文及已核验的原公式。`:'',
    result.preferenceError?`优先打开未生效：${result.preferenceError}。`:'',
    result.outputWarning?`${result.outputWarning}。`:''
  ].filter(Boolean).join(''));
}
bind('prefer-original', () => run(async () => { await host.preferOriginal(host.item); status('这篇论文已改为优先打开原文。'); }));
async function translateAndGenerate(signal:AbortSignal,retranslate=false) {
  applyGraphicRegions(project!);applyProseGroups(project!);
  revision++;dirty=true;await save();
  if(input('source-audit-before-review').checked){
    const pending=pendingSourceAudit(project!);
    if(pending.length){
      const {client}=await provider(signal);
      try{
        await auditSource(client,pending,signal,(completed,total)=>{
          phase('筛查原文提取异常',completed,total,'段');status(`正在筛查原文提取异常 ${completed}/${total} 段…`);
        },async()=>{revision++;dirty=true;await save();});
      }catch(error:any){
        if(error?.status===400&&error?.code==='unsupported_task')throw new Error('本机代理尚不支持全文提取筛查；请更新并重启配套代理。');
        throw error;
      }
    }
  }
  if(retranslate||project!.retranslation){
    const {client,settings}=await provider(signal);
    if(!project!.terminologyReady)await identifyTerms(client);
    const pending=beginRetranslation(project!,formSettings());
    revision++;dirty=true;await save();
    try{await translateRemaining(client,settings,signal,false,pending);}
    catch(error:any){
      if(error?.code!=='PW_PROTECTION_BATCH'||!automaticVision())throw error;
      await repairReview(signal,new Set(error.blockIDs));
    }
    if(project!.retranslation?.pending.length)throw new Error(`还有 ${project!.retranslation.pending.length} 段重译未完成。旧 PDF 保留，点击「继续重译并生成 PDF」续跑。`);
  }
  if(automaticVision()){
    const earlyReview=project!.blocks.filter(b=>canTranslate(b)&&!b.edited&&(b.formulaProgress||!b.translation.trim()&&sourceNeedsVision(b)));
    if(earlyReview.length)await repairReview(signal,new Set(earlyReview.map(b=>b.id)));
  }
  if(project!.blocks.some(block=>canTranslate(block)&&!automaticOriginalMatches(project!,block)&&!block.translation.trim())) {
    const { client, settings } = await provider(signal);
    try{await translateRemaining(client, settings, signal);}catch(error:any){
      if(error?.code!=='PW_PROTECTION_BATCH'||!automaticVision())throw error;
      status(`已保存其他段落，正在为 ${error.blockIDs.join('、')} 恢复保护内容…`);
      await repairReview(signal,new Set(error.blockIDs));
    }
  }
  if(automaticVision()&&project!.blocks.some(b=>canTranslate(b)&&needsReview(b)&&!b.edited)){
    await repairReview(signal);
    const unresolved=project!.blocks.filter(b=>canTranslate(b)&&needsReview(b)&&!b.edited&&!automaticOriginalMatches(project!,b));
    if(unresolved.length)throw new Error(`自动恢复未完成：${reviewDetails(unresolved)}。已有进度已保存。`);
  }
  for(let attempt=0;attempt<2;attempt++){
    try{await generatePDF(signal);if(project!.retranslation){delete project!.retranslation;revision++;dirty=true;await save();}return;}
    catch(error:any){if(error?.code!=='PW_RENDER_REPAIR')throw error;
      await repairReview(signal,new Set(error.blockIDs));}
  }
  throw new Error('PDF 排版自动恢复仍未完成，已有译文和进度已保留。');
}
bind('start', () => run(signal=>translateAndGenerate(signal)));
bind('restart', () => run(signal=>translateAndGenerate(signal,true)));
bind('export', () => run(async () => { await host.exportProject(window, project); status('导出操作完成。项目包含论文文本，请按需要保管。'); }));
bind('import', () => run(async () => { const p = await host.importProject(window,host.item,project); if (p) { project = p; status('已导入修订；可以重新生成 PDF。'); } }));
for(const filter of paragraphFilters)bind('filter-'+filter,()=>{
  if(busy||switching||!project)return;
  paragraphFilter=filter;list(true);updateControls();
});
$('translation').addEventListener('input', () => { if (selected) {
  const updated=area('translation').value;
  selected.translationBoldRanges=remapTextRanges(selected.translation,updated,selected.translationBoldRanges);
  selected.translationMathRefs=remapTextRanges(selected.translation,updated,selected.translationMathRefs);
  selected.translation=updated;selected.edited=true;selected.translationNeedsRefresh=false;delete selected.formulaProgress;delete selected.formulaImages;delete selected.automaticOriginal;delete selected.sourceRepairReason;delete selected.translationFailure;delete selected.translationRecovery;changed();
  selected.translationVisionKey=visionTranslationKey(selected);
} });
$('vision-text').addEventListener('input',()=>{if(selected?.vision){
  const text=area('vision-text').value;
  if(text===selected.vision.sourceText)visionDrafts.delete(selected.id);else visionDrafts.set(selected.id,text);
  $('vision-status').textContent=visionDrafts.has(selected.id)?'识别修订尚未保存；验证失败时会保留此草稿，便于继续修改。':'识别原文没有未保存的修改。';
}});
for(const kind of regionKinds)bind('kind-'+kind,()=>{
  if(!project||!selected||busy||switching)return;
  $<HTMLDetailsElement>('kind-control').open=false;
  if(selected.kind!==kind){
    selected.kind=kind;selected.kindEdited=true;
    delete selected.formulaProgress;
    delete selected.formulaImages;
    delete selected.automaticOriginal;
    applyGraphicRegions(project);applyProseGroups(project);
    changed();list(true);updateControls();
  }
  $(selected?'kind-summary':'filter-'+paragraphFilter).focus();
});
for(const ids of Object.values(profileIDs)){
  input(ids.base).addEventListener('change',configurationView);
  input(ids.model).addEventListener('change',configurationView);
  input(ids.key).addEventListener('input',configurationView);
}
for(const name of PROVIDERS){
  bind(`${name}-edit`,()=>{editingModel=name;configurationView();});
  input(`${name}-enabled`).addEventListener('change',configurationView);
  for(const [direction,delta] of [['up',-1],['down',1]] as const)bind(`${name}-${direction}`,()=>{
    const index=providerOrder.indexOf(name),next=index+delta;
    if(next<0||next>=providerOrder.length)return;
    [providerOrder[index],providerOrder[next]]=[providerOrder[next],providerOrder[index]];configurationView();
  });
}
input('auto-fallback').addEventListener('change',configurationView);
window.addEventListener('beforeunload', event => {
  if (busy || dirty || visionDrafts.size) { event.preventDefault(); event.returnValue = ''; }
});
window.addEventListener('unload', () => { sourcePreview.cancel();abort?.abort(); clearTimeout(autosave);clearInterval(progressTimer); if (dirty) void save().catch(() => {}); });
(window as any).paperWeaveBeforeShutdown = async () => {
  sourcePreview.cancel();abort?.abort();
  await save();
  busy = false; dirty = false;
};
const currentTitle=()=>project?.source.title||host.binding?.title||$('paper-title').textContent||'当前论文';
(window as any).paperWeaveGetState=()=>({binding:host.binding||host.item,title:currentTitle(),busy,switching});
(window as any).paperWeaveCancelSwitch=()=>{switching=false;updateControls();};
(window as any).paperWeavePrepareSwitch=async(target:{title:string})=>{
  if(busy||switching){status(`《${currentTitle()}》正在处理，请等待完成或取消后再打开《${target.title}》。`);return false;}
  if(visionDrafts.size)throw new Error('识别原文还有未保存的修订，请先保存后再切换论文。');
  switching=true;updateControls();status(`正在保存《${currentTitle()}》，准备打开《${target.title}》…`);
  try{
    await save();
    if(dirty)throw new Error('修订尚未完成保存，已保留当前论文，请先保存后再切换。');
    return true;
  }catch(error:any){switching=false;updateControls();status(`未能保存当前论文，已停止切换：${error.message}`,true);throw error;}
};
  showSettings(); updateControls();
  input('make-preferred').checked = host.preferBilingual();
  $('paper-title').textContent = host.binding?.title||host.item.parentItem?.getField('title')||host.item.getField('title');
  document.title=`PaperWeave · ${$('paper-title').textContent}`;
  await run(async signal => {
    phase('读取 PDF 项目');status('正在读取论文项目…');
    const loaded:Project=await host.loadProject(host.item,status,signal);
    if(host.binding&&(loaded.source.libraryID!==host.binding.libraryID||loaded.source.key!==host.binding.key))
      throw new Error('返回的译文项目与目标论文不一致，已停止载入，请重新打开目标 PDF。');
    project=loaded;
    const reviewCount=loaded.blocks.filter(b=>paragraphNeedsReview(loaded,b)).length;
    paragraphFilter=reviewCount?'review':'all';
    $('paper-title').textContent=project!.source.title||$('paper-title').textContent;
    document.title=`PaperWeave · ${$('paper-title').textContent}`;
    status(`已载入 ${project!.blocks.length} 个区域；点击「翻译并生成 PDF」自动处理。`);
    if (project!.pages.some(p => p.extractionDegraded)) status('部分页面的版面分析已降级，生成时将自动检查疑难段落。');
    if(reviewCount)status(`已载入 ${loaded.blocks.length} 个区域，${reviewCount} 段可在「待复核」中查看。`);
    if(project!.extractionUpgradeAttempted===EXTRACTION_VERSION && project!.extractionVersion!==EXTRACTION_VERSION)
      status('未能安全更新旧项目的段落结构，原项目与译文均已保留。');
  });
  ($('settings-panel') as HTMLDetailsElement).open=!configured();
}

function start() {
  (window as any).paperWeaveReady = initialize().catch((error: any) => {
    const output = document.getElementById('status');
    if (output) {
      output.textContent = `工作台初始化失败：${error.message || '未知错误'}`;
      output.classList.add('error');
    }
  });
}
if (document.readyState === 'loading') window.addEventListener('DOMContentLoaded', start, { once: true });
else start();
