import assert from 'node:assert/strict';

export async function verifyAutomaticReview(moduleFor){
  const {completeAutomaticReview}=await moduleFor('src/automaticReview.ts');
  const {automaticOriginalMatches,validateProject,blockInputKey}=await moduleFor('src/model.ts');
  const vision=await moduleFor('src/vision.ts');
  const {captureVisionImages}=await moduleFor('src/visionCapture.ts');
  const {applyGraphicRegions}=await moduleFor('src/graphics.ts');
  const {reconcileExtraction}=await moduleFor('src/upgrade.ts');
  const settings={baseURL:'https://example.test/v1',model:'test-vision',prompt:''},signal=new AbortController().signal;
  const bytes=new Uint8Array(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4//8/AAX+Av4N70a4AAAAAElFTkSuQmCC','base64'));
  const png=vision.pngDataURL(bytes);
  const make=()=>({schema:1,pluginVersion:'test',source:{libraryID:1,key:'AUTO0001',hash:'source',title:'Automatic fixture'},
    blocks:[{id:'b1',source:'Use x in the paragraph.',kind:'body',rects:[[0,40,600,500,640]],translation:'保存的旧译文。',edited:false,translationNeedsRefresh:true,
      mathSpans:[{start:4,end:5,representation:'source',rects:[[0,60,610,75,620]],fontSize:10,baselines:[612],features:[],reason:'fixture'}]}],
    pages:[{viewRect:[0,0,612,792]}],terms:[],terminologyReady:true,outputs:[],created:'',updated:''});
  let p=make(),b=p.blocks[0],calls=0,saves=0,uncertain=true;
  const client={json:async(_system,payload)=>{calls++;return{block_id:payload.block_id,kind:'body',source_text:String.raw`Use \(x\) in the paragraph.`,uncertain,issues:uncertain?['Index cannot be read.']:[]};}};
  const ops={
    recognize:async mode=>{const images=vision.visionCrops(p,b,mode).map(r=>({...r,dataURL:png,fingerprint:vision.visionFingerprint(png)}));
      b.vision=await vision.recognizeVision(client,settings,p,b,images,signal,mode);return b.vision;},
    translate:async()=>{b.translation=String.raw`在段落中使用 \(x\)。`;b.translationVisionKey=b.vision.cacheKey;b.translationNeedsRefresh=false;b.mathSpans=[];delete b.sourceRepairReason;},
    save:async()=>{saves++;}
  };
  assert.equal(await completeAutomaticReview(p,b,ops,signal),'original');
  assert.equal(calls,4,'two bounded passes, each with one diagnostic reread');assert.ok(saves);validateProject(p);
  assert.equal(b.translation,'保存的旧译文。');assert.equal(b.vision.active,false);assert.equal(b.translationNeedsRefresh,true);
  assert.ok(automaticOriginalMatches(p,b));assert.equal(b.automaticOriginal.inputKey,blockInputKey(b));
  assert.match(b.automaticOriginal.reason,/Index/);assert.ok(b.automaticOriginal.evidence.length);
  assert.equal(await completeAutomaticReview(p,b,ops,signal),'original');assert.equal(calls,4,'restarting a completed decision does not spend more quota');
  const same=structuredClone(p);assert.equal(reconcileExtraction(same,structuredClone(p)),true);assert.ok(same.blocks[0].automaticOriginal,'exact source/geometry upgrade preserves the receipt');
  const moved=structuredClone(p),fresh=structuredClone(p);fresh.blocks[0].rects[0][2]-=10;
  assert.equal(reconcileExtraction(moved,fresh),true);assert.equal(moved.blocks[0].automaticOriginal,undefined,'changed geometry invalidates the receipt');
  const foreign=structuredClone(p);foreign.source.key='OTHER001';assert.equal(automaticOriginalMatches(foreign,foreign.blocks[0]),false);assert.throws(()=>validateProject(foreign),/不匹配/);
  b.source+=' Changed.';assert.equal(automaticOriginalMatches(p,b),false);b.edited=true;
  assert.equal(await completeAutomaticReview(p,b,ops,signal),'manual');assert.equal(calls,4,'manual wording never enters recovery');

  p=make();b=p.blocks[0];uncertain=false;calls=0;
  assert.equal(await completeAutomaticReview(p,b,ops,signal),'translated');assert.equal(calls,1);assert.equal(b.automaticOriginal,undefined);

  p=make();b=p.blocks[0];b.source='MFlashKV delivers1 .5–1.8× the throughput at 48–52% lower latency.';
  b.mathSpans=[];b.translationNeedsRefresh=false;
  assert.ok(vision.visionNeedsReview(b),'a split decimal enters review without a flagged formula');
  const numberImages=vision.visionCrops(p,b).map(r=>({...r,dataURL:png,fingerprint:vision.visionFingerprint(png)}));
  const decimalSource=String.raw`MFlashKV delivers \(1.5\text{–}1.8\times\) the throughput at 48–52% lower latency.`;
  let decimalReads=0;
  const rereadDecimal=()=>vision.recognizeVision({json:async()=>{
    decimalReads++;return{block_id:b.id,kind:'body',source_text:decimalSource,uncertain:false,issues:[]};
  }},settings,p,b,numberImages,signal);
  const numericIssue='识别中的数字或编号与本地提取不同（缺少：1、5；多出：1.5），请对照原图核对。';
  b.vision={...await rereadDecimal(),recognitionVersion:5,status:'review',issues:[numericIssue]};
  b.automaticOriginal={version:1,recoveryVersion:2,libraryID:p.source.libraryID,sourceKey:p.source.key,sourceHash:p.source.hash,
    inputKey:blockInputKey(b),reason:numericIssue,at:new Date().toISOString(),model:settings.model,evidence:[numberImages[0].fingerprint]};
  decimalReads=0;
  assert.ok(vision.retryLegacySplitDecimal(p,b));
  const legacy=structuredClone(p);
  const oldSource=b.source;
  const {recordTranslation}=await moduleFor('src/provider.ts');
  const translateDecimal=async()=>recordTranslation(b,{text:'MFlashKV 的吞吐量达到 1.5–1.8 倍，延迟降低 48–52%。',boldRanges:[]},settings);
  assert.equal(await completeAutomaticReview(p,b,{...ops,
    recognize:async()=>b.vision=await rereadDecimal(),
    translate:translateDecimal
  },signal),'translated');
  assert.equal(decimalReads,1,'a corrected reading passes on the first image request');
  assert.equal(b.source,oldSource,'canonical PDF extraction is preserved');
  assert.equal(b.vision.active,true);assert.equal(b.vision.status,'ready');assert.equal(b.automaticOriginal,undefined);
  assert.equal(vision.visionNeedsReview(b),false);validateProject(p);
  const savedReading={...b.vision,active:false};
  p=legacy;b=p.blocks[0];b.vision=savedReading;
  assert.equal(await completeAutomaticReview(p,b,{...ops,
    recognize:async()=>{throw new Error('A completed image read should be reused after interruption');},
    translate:translateDecimal
  },signal),'translated');

  const {auditSource,pendingSourceAudit,sourceAuditFinding}=await moduleFor('src/sourceAudit.ts');
  p=make();b=p.blocks[0];b.source='The scheduler runs onGPU at O.8 GHz.';b.mathSpans=[];b.translationNeedsRefresh=false;
  const finding={block_id:b.id,evidence:'onGPU at O.8',reason:'Joined word and likely damaged digit.'};
  await assert.rejects(auditSource({json:async()=>({findings:[{...finding,evidence:'invented quote'}]})},
    pendingSourceAudit(p),signal,()=>{},async()=>{}),/未对应/u);
  assert.equal(b.sourceAudit,undefined);
  await auditSource({json:async()=>({findings:[finding]})},pendingSourceAudit(p),signal,()=>{},async()=>{saves++;});
  assert.equal(pendingSourceAudit(p).length,0);assert.equal(sourceAuditFinding(b).evidence,finding.evidence);
  const auditImages=vision.visionCrops(p,b).map(r=>({...r,dataURL:png,fingerprint:vision.visionFingerprint(png)}));
  const correction='The scheduler runs on GPU at 0.8 GHz.';
  const readCorrected=agree=>{
    let reads=0;
    return vision.recognizeVision({json:async(_prompt,payload)=>{
      reads++;
      if(reads===1)assert.deepEqual(payload.suspected_extraction_error,{evidence:finding.evidence,reason:finding.reason});
      else{assert.equal(reads,2);assert.equal(payload.approximate_text,'');assert.equal(payload.suspected_extraction_error,undefined);}
      const source_text=reads===1?correction:correction.replace('0.8',agree?String.raw`\(0.8\)`:'0.9');
      return{block_id:b.id,kind:'body',source_text,uncertain:false,issues:[]};
    }},settings,p,b,auditImages,signal);
  };
  const disputed=await readCorrected(false);assert.equal(disputed.status,'review');assert.match(disputed.issues.join(' '),/独立读图/u);
  assert.equal(b.translation,'保存的旧译文。');
  b.vision=await readCorrected(true);assert.equal(b.vision.status,'ready','two agreeing image reads can correct a genuinely wrong extracted digit');
  b.source+=' New text.';assert.equal(sourceAuditFinding(b),undefined);assert.equal(pendingSourceAudit(p).length,1);

  for(const error of [new Error('disk write failed'),Object.assign(new Error('offline'),{code:'ECONNRESET'}),Object.assign(new Error('HTTP 401'),{status:401})]){
    p=make();b=p.blocks[0];
    await assert.rejects(completeAutomaticReview(p,b,{...ops,recognize:async()=>{throw error;}},signal),e=>e===error);
    assert.equal(b.automaticOriginal,undefined,'runtime and service failures cannot masquerade as resolved content');
  }
  p=make();b=p.blocks[0];const stop=new AbortController();
  await assert.rejects(completeAutomaticReview(p,b,{...ops,recognize:async()=>{stop.abort();return{};}},stop.signal),{name:'AbortError'});assert.equal(b.automaticOriginal,undefined);

  p=make();b=p.blocks[0];let formatCalls=0;
  const images=vision.visionCrops(p,b).map(r=>({...r,dataURL:png,fingerprint:vision.visionFingerprint(png)}));
  const corrected=await vision.recognizeVision({json:async(_s,payload)=>{
    formatCalls++;if(formatCalls===2)assert.match(payload.recheck.validation_error,/边界/);
    return{block_id:b.id,kind:'body',source_text:formatCalls===1?String.raw`Use \(x in the paragraph.`:String.raw`Use \(x\) in the paragraph.`,uncertain:false,issues:[]};
  }},settings,p,b,images,signal);
  assert.equal(formatCalls,2);assert.equal(corrected.status,'ready','format failures get diagnostic recovery, not a human hold');
  await assert.rejects(vision.recognizeVision({json:async()=>({block_id:'foreign'})},settings,p,b,images,signal),e=>e.fatal===true);
  const details=vision.visionCrops(p,b,'context');assert.equal(details.length,2);assert.equal(details[1].role,'detail');
  assert.deepEqual(details[1].box,{left:56,bottom:606,right:79,top:624});
  b.mathSpans[0].rects.push([0,10,200,600,250]);assert.equal(vision.visionCrops(p,b,'context').length,2,'unowned mathematical coordinates cannot expand screenshots');
  const cached=new Map();let rendered=0;
  const captured=await captureVisionImages(p,b,async()=>{rendered++;return bytes;},{read:async k=>cached.get(k),write:async(k,v)=>cached.set(k,v)},signal,()=>{},'context');
  assert.equal(captured.length,2);assert.equal(captured[1].role,'detail');assert.equal(rendered,2);
  await assert.rejects(vision.recognizeVision(client,settings,p,b,captured,signal),/绑定不一致/,'detail images cannot be passed off as normal paragraph captures');

  // Complete phase-delimited algorithms retain all 42 steps, but not neighboring prose.
  p=make();const line=(id,source,top,extra={})=>({id,source,kind:'body',rects:[[0,40,top-8,500,top]],translation:'saved '+id,edited:false,...extra});
  p.blocks=[line('title','Algorithm 1 Routing procedure',750),line('input','Require: input X. Ensure: output Y.',738)];
  let y=726;
  for(let n=1;n<=42;n++){
    if([7,16,31].includes(n)){p.blocks.push(line('phase'+n,({7:'Stage-I: Expert knowledge acquisition',16:'Stage-II: Public-anchored calibration',31:'Inference: Rehearsal-free routing'})[n],y));y-=12;}
    p.blocks.push(line('step'+n,`${n}: Update the expert state`,y));y-=12;
  }
  p.blocks.push(line('prose','Discussion: The following paragraph explains a separate result.',y),line('outside','43: unrelated numbered prose',y-12));
  const original=structuredClone(p.blocks);const {groups}=applyGraphicRegions(p);const g=groups.find(g=>g.family==='algorithm');
  assert.equal(g.blockIDs.length,47);for(let n=1;n<=42;n++)assert.ok(g.blockIDs.includes('step'+n));
  assert.equal(p.blocks.at(-1).originalGraphic,undefined);assert.equal(p.blocks.at(-2).originalGraphic,undefined);
  p.blocks.forEach((v,i)=>assert.equal(v.translation,original[i].translation));
  p.blocks.find(v=>v.id==='phase16').kindEdited=true;applyGraphicRegions(p);assert.equal(p.blocks.find(v=>v.id==='phase16').originalGraphic,undefined);
  assert.equal(p.blocks.find(v=>v.id==='step16').originalGraphic,undefined,'manual phase boundary stops later step capture');
  console.log('PASS automatic review: bounded source-bound recovery, no-confirmation completion, cached receipts, provenance, stale/foreign rejection, manual edits, runtime failure/cancellation, format reread, owned details and complete phase algorithms');
}
