import type { Block, Project, Rect } from './model';
import {sourceCrop,unionBox as union,type SourceBox as GraphicBox} from './sourceBounds';
export interface GraphicGroup {
  anchorID:string;blockIDs:string[];sourcePage:number;box:GraphicBox;
  family:'figure'|'table'|'caption'|'algorithm';label?:string;
}
/** Keep padding inside the midpoint to every adjacent graphic, horizontally
 * as well as vertically, so a complete crop cannot pick up neighboring text.
 */
export function graphicCropBox(group:GraphicGroup,groups:GraphicGroup[],crop:GraphicBox,pad=3):GraphicBox|undefined {
  const neighbors=groups.filter(other=>other!==group&&other.sourcePage===group.sourcePage);
  const vertical=neighbors.filter(other=>Math.min(other.box.right,group.box.right)>Math.max(other.box.left,group.box.left));
  const horizontal=neighbors.filter(other=>Math.min(other.box.top,group.box.top)>Math.max(other.box.bottom,group.box.bottom));
  const below=vertical.filter(o=>o.box.top<=group.box.bottom).map(o=>(group.box.bottom-o.box.top)/2);
  const above=vertical.filter(o=>o.box.bottom>=group.box.top).map(o=>(o.box.bottom-group.box.top)/2);
  const left=horizontal.filter(o=>o.box.right<=group.box.left).map(o=>(group.box.left-o.box.right)/2);
  const right=horizontal.filter(o=>o.box.left>=group.box.right).map(o=>(o.box.left-group.box.right)/2);
  return sourceCrop(crop,group.box,{left:group.box.left-Math.min(pad,...left),bottom:group.box.bottom-Math.min(pad,...below),
    right:group.box.right+Math.min(pad,...right),top:group.box.top+Math.min(pad,...above)});
}
interface CaptionLabel {family:'figure'|'table';key:string;label:string}
function captionLabel(source:string):CaptionLabel|undefined {
  const match=source.match(/^(Figure|Fig\.?|Table)\s*([A-Za-z]?\d+(?:\.\d+)*)/iu);
  if(!match)return;
  const family=/^table$/iu.test(match[1])?'table':'figure';
  return {family,key:family+':'+match[2].toLowerCase(),label:match[0]};
}
export const hasCaptionPrefix=(source:string)=>/^(?:Figure|Fig\.?|Table)\s*[A-Za-z]?\d+(?:\.\d+)*\s*(?:[|:：]|\.(?=\s|[A-Z]))\s*\S/iu.test(source);
const isCaption=(b:Block)=>b.kind==='caption'||!b.kindEdited&&(b.kind==='body'||b.kind==='keep')&&hasCaptionPrefix(b.source);
const compactTitle=(s:string)=>s.normalize('NFKC').replace(/\s+/gu,'').toLowerCase();
function bounds(blocks:Block[],page:number):GraphicBox|undefined {
  const rects=blocks.flatMap(block=>block.rects).filter(rect=>rect[0]===page);
  if(!rects.length)return;
  return {left:Math.min(...rects.map(rect=>rect[1])),bottom:Math.min(...rects.map(rect=>rect[2])),
    right:Math.max(...rects.map(rect=>rect[3])),top:Math.max(...rects.map(rect=>rect[4]))};
}
function nearby(rect:Rect,box:GraphicBox):boolean {
  const horizontal=Math.min(rect[3],box.right)-Math.max(rect[1],box.left);
  const gap=Math.max(0,rect[2]-box.top,box.bottom-rect[4]);
  return horizontal>0&&gap<=24;
}

/** Keep source panels, legends, subcaptions and main captions in one crop per source page. */
function sequentialGroups(project:Project):GraphicGroup[] {
  const groups:GraphicGroup[]=[];
  const paperTitle=compactTitle(project.source?.title||'');
  for(let sourcePage=0;sourcePage<project.pages.length;sourcePage++) {
    const view=project.pages[sourcePage].viewRect;
    let active:Block[]=[],family:'figure'|'table'|undefined,primary:CaptionLabel|undefined;
    const flush=()=>{
      const box=bounds(active,sourcePage);
      if(box&&active.length)groups.push({anchorID:active[0].id,blockIDs:active.map(block=>block.id),sourcePage,box,
        family:family||'caption',label:primary?.label});
      active=[];family=undefined;primary=undefined;
    };
    for(const block of project.blocks) {
      const rects=block.rects.filter(rect=>rect[0]===sourcePage);
      if(!rects.length)continue;
      if(block.kind==='caption'&&!block.kindEdited&&sourcePage>0&&view&&paperTitle&&compactTitle(block.source)===paperTitle&&
        rects.every(r=>r[2]>=view[3]-(view[3]-view[1])*.12))continue;
      const core=block.kind==='figure'?'figure':block.kind==='table'?'table':undefined;
      if(core) {
        const previousBox=bounds(active,sourcePage),currentBox=bounds([block],sourcePage);
        if(primary&&previousBox&&currentBox&&Math.min(previousBox.right,currentBox.right)<=Math.max(previousBox.left,currentBox.left))flush();
        const label=core==='table'?captionLabel(block.source):undefined;
        if(label&&primary&&label.key!==primary.key)flush();
        if(family&&family!==core)flush();
        family=core;active.push(block);
        // Some SDT table nodes already contain their own table caption.
        if(core==='table')primary ||= captionLabel(block.source);
        continue;
      }
      if(isCaption(block)) {
        const label=captionLabel(block.source);
        if(label&&((primary&&primary.key!==label.key)||(family&&family!==label.family)))flush();
        const hasCore=active.some(item=>item.kind==='figure'||item.kind==='table');
        active.push(block);
        if(label) {
          const trailing=!primary&&(hasCore||active.length>1);
          primary=label;family=label.family;
          if(trailing)flush();
        }
        continue;
      }
      const box=bounds(active,sourcePage);
      const auxiliaryLabel=!block.frontMatter&&block.kind==='keep'&&block.sourceFlowClass==='auxiliary'&&
        block.sourceType==='paragraph'&&box&&rects.some(rect=>nearby(rect,box));
      if(auxiliaryLabel){active.push(block);continue;}
      flush();
    }
    flush();
  }
  return groups.flatMap(group=>{
    const members=group.blockIDs.map(id=>project.blocks.find(block=>block.id===id)!);
    const hasCore=members.some(block=>block.kind==='figure'||block.kind==='table');
    const caption=members.find(block=>captionLabel(block.source));
    if(!caption)return hasCore?[group]:[]; // An isolated axis label is not a complete graphic.
    const captionBox=bounds([caption],group.sourcePage)!;
    if(group.family!=='figure')return hasCore?[group]:[{...group,box:captionBox}];
    const core=bounds(members.filter(block=>block.kind==='figure'||block.kind==='table'),group.sourcePage);
    const box=core?group.box:captionBox;
    const view=project.pages[group.sourcePage].viewRect;
    // Recover untagged figure content above the known region. A boundary can limit
    // this extension, but must never cut into a detected panel or its caption.
    const barriers=project.blocks.filter(block=>block!==caption&&!group.blockIDs.includes(block.id)&&
      (['body','heading','reference','math','code','table','figure'].includes(block.kind)||block.kind==='keep'&&(block.sourceFlowClass==='excluded'||!!block.frontMatter)||
       isCaption(block)&&!!captionLabel(block.source)))
      .flatMap(block=>{
        const excluded=block.sourceFlowClass==='excluded';
        return block.rects.filter(([page,left,bottom,right,top])=>{
          if(page!==group.sourcePage||bottom<box.top||right<=left||top<=bottom)return false;
          if(view&&(left<view[0]-2||bottom<view[1]-2||right>view[2]+2||top>view[3]+2))return false;
          // Rotated margin labels can have stale rectangles that reach into the text column.
          if(excluded&&top-bottom>right-left)return false;
          const span=core||box;
          return Math.min(right,span.right)>Math.max(left,span.left);
        }).map(rect=>({bottom:rect[2],clearance:excluded?12:6}));
      }).sort((a,b)=>a.bottom-b.bottom);
    const above=barriers[0];
    const limit=above?above.bottom-above.clearance:core?box.top:(view?.[3]??box.top)-34;
    const recovered={...box,top:Math.max(box.top,limit)};
    if(core)return [{...group,box:recovered}];
    const included=members.filter(block=>block===caption||block.rects.some(rect=>rect[0]===group.sourcePage&&
      rect[1]>=recovered.left-3&&rect[3]<=recovered.right+3&&rect[2]>=recovered.bottom&&rect[4]<=recovered.top));
    return[{...group,anchorID:included[0].id,blockIDs:included.map(block=>block.id),box:recovered}];
  });
}

const contains=(box:GraphicBox,r:Rect)=>r[1]>=box.left-1&&r[3]<=box.right+1&&r[2]>=box.bottom-1&&r[4]<=box.top+1;
const clean=(s:string)=>s.replace(/^\s*(?:•\s*|\d+[.)]\s+)/u,'');
const algorithmTitle=(b:Block)=>/^(?:Algorithm|Procedure)\s*\d+(?=\s|[:.)]|[A-Z])/u.test(clean(b.source))&&
  (['heading','caption','code','table'].includes(b.kind)||/\b(?:Input|Output|Require|Ensure)\s*:|←/u.test(b.source));
const algorithmLine=(b:Block)=>!b.kindEdited&&!b.frontMatter&&
  (b.source.length<650||b.kind==='table'&&b.source.length<8000&&(b.source.match(/←/gu)||[]).length>=2)&&
  (/^(?:\d+\s*:|\(\d+\)\s+|\/\/|(?:Input|Output|Require|Ensure|Notation)\b|Later,?\s+given\b|(?:parallel\s+for|return|end\s*(?:if|for|while))\b)/iu.test(clean(b.source))||
   /\bkernel\s*\([^\n]*\)\s*[→:]/iu.test(b.source)||
   b.kind==='math'||/^[^.!?]{0,90}←/u.test(clean(b.source)));
function algorithmCore(b:Block):boolean {
  return algorithmTitle(b)||b.kind==='table'&&/\bAlgorithm\s*\d+/u.test(b.source)&&/\b(?:Input|Output|Require|Ensure)\s*:|←/u.test(b.source);
}

/** Physical regions own their interior text, regardless of SDT's fragmented reading order. */
export function graphicGroups(project:Project):GraphicGroup[] {
  const groups=sequentialGroups(project),byID=new Map(project.blocks.map((b,i)=>[b.id,{b,i}]));
  // Some algorithm captions are ordinary paragraph nodes. Require an adjacent,
  // aligned Input/Require block as physical evidence before claiming the title.
  const title=(b:Block)=>algorithmTitle(b)||b.kind==='body'&&b.source.length<650&&
    /^(?:Algorithm|Procedure)\s*\d+\s+[A-Z]/u.test(clean(b.source))&&b.rects.length===1&&
    project.blocks.some(next=>next!==b&&!next.kindEdited&&/^(?:Input|Require)\b/iu.test(clean(next.source))&&
      next.rects.length===1&&next.rects[0][0]===b.rects[0][0]&&Math.abs(next.rects[0][1]-b.rects[0][1])<12&&
      b.rects[0][2]-next.rects[0][4]>=-1&&b.rects[0][2]-next.rects[0][4]<=18);
  // A caption may follow a mixture of image, vector and table nodes describing
  // one figure. Merge touching fragments and overlapping, unnumbered panels.
  for(const figure of groups.filter(g=>g.family==='figure'&&g.label)){
    const caption=figure.blockIDs.map(id=>byID.get(id)!.b).find(b=>captionLabel(b.source)?.label===figure.label);
    const box=caption&&bounds([caption],figure.sourcePage);if(!box)continue;
    for(let i=groups.length-1;i>=0;i--){
      const candidate=groups[i];if(candidate===figure||candidate.sourcePage!==figure.sourcePage||
        !['figure','table'].includes(candidate.family)||candidate.label)continue;
      const x=Math.min(box.right,candidate.box.right)-Math.max(box.left,candidate.box.left);
      const gap=candidate.box.bottom-box.top;
      const core=bounds(figure.blockIDs.map(id=>byID.get(id)!.b).filter(b=>b.kind==='figure'||b.kind==='table'),figure.sourcePage);
      const overlap=core?Math.min(core.top,candidate.box.top)-Math.max(core.bottom,candidate.box.bottom):0;
      const joined=core&&overlap>=Math.min(core.top-core.bottom,candidate.box.top-candidate.box.bottom)*.5;
      if(x<Math.min(box.right-box.left,candidate.box.right-candidate.box.left)*.5||gap< -3||gap>24&&!joined)continue;
      figure.box=union(figure.box,candidate.box);figure.blockIDs=[...new Set([...figure.blockIDs,...candidate.blockIDs])];groups.splice(i,1);
    }
  }
  for(const group of groups)if(group.blockIDs.some(id=>algorithmCore(byID.get(id)!.b)||title(byID.get(id)!.b))){
    group.family='algorithm';group.label ||= group.blockIDs.map(id=>byID.get(id)!.b.source.match(/\bAlgorithm\s*\d+/u)?.[0]).find(Boolean);
  }
  // SDT can split a Symbol/Description table into ordinary paragraph rows.
  // Extend only a trusted table core through adjacent, indented notation rows;
  // a numbered table, narrative paragraph or manual edit remains a boundary.
  for(const group of groups.filter(g=>g.family==='table'&&g.label&&g.blockIDs.some(id=>/Symbol\s*Description/iu.test(byID.get(id)!.b.source)))){
    const rows=project.blocks.filter(b=>!group.blockIDs.includes(b.id)&&b.kind==='body'&&!b.kindEdited&&
      (!b.edited||b.originalGraphic?.family==='table'&&b.originalGraphic.anchorID===group.anchorID)&&!b.frontMatter&&b.rects.length===1&&b.rects[0][0]===group.sourcePage)
      .sort((a,b)=>b.rects[0][4]-a.rects[0][4]);
    for(const b of rows){
      const r=b.rects[0],gap=group.box.bottom-r[4];
      if(gap< -1||gap>12||r[1]<group.box.left-8||r[3]>group.box.right+8||b.source.length>650)continue;
      const dataRow=(b.mathSpans?.length||0)>=2&&!/[.!?]\s+[A-Z]/u.test(b.source);
      const sectionRow=b.source.length<90&&/^[A-Z][^.!?\n]{1,45}:\s+[A-Za-z]/u.test(b.source);
      if(!dataRow&&!sectionRow)continue;
      if(groups.some(other=>other!==group&&other.sourcePage===group.sourcePage&&other.box.top<group.box.bottom&&other.box.top>r[4]))continue;
      group.box=union(group.box,bounds([b],group.sourcePage)!);group.blockIDs.push(b.id);
    }
  }
  for(const block of project.blocks){
    if(block.kindEdited||!title(block))continue;
    for(const sourcePage of new Set(block.rects.map(r=>r[0]))){
      if(groups.some(g=>g.sourcePage===sourcePage&&g.blockIDs.includes(block.id)))continue;
      groups.push({anchorID:block.id,blockIDs:[block.id],sourcePage,box:bounds([block],sourcePage)!,family:'algorithm',
        label:block.source.match(/\b(?:Algorithm|Procedure)\s*\d+/u)?.[0]});
    }
  }
  // Attach only nearby structural lines. Ordinary explanatory prose is a hard boundary.
  // A short phase label is structural only inside an existing algorithm and with
  // a physically adjacent numbered/control-flow step below it. Topic alone is insufficient.
  const phaseLabel=(b:Block)=>!b.kindEdited&&!b.edited&&!b.frontMatter&&b.rects.length===1&&
    /^[A-Za-z][A-Za-z0-9 \u2013-]{0,50}:\s+[^\n.!?]{1,120}$/u.test(b.source.trim())&&
    project.blocks.some(next=>next!==b&&algorithmLine(next)&&/^(?:\d+\s*:|\(\d+\)|(?:parallel\s+)?for\b|while\b)/iu.test(clean(next.source))&&
      next.rects.length===1&&next.rects[0][0]===b.rects[0][0]&&
      Math.min(next.rects[0][3],b.rects[0][3])>Math.max(next.rects[0][1],b.rects[0][1])&&
      b.rects[0][2]-next.rects[0][4]>=-1&&b.rects[0][2]-next.rects[0][4]<=18);
  const structural=(b:Block)=>algorithmLine(b)||phaseLabel(b);
  for(const group of groups.filter(g=>g.family==='algorithm')){
    let changed=true;
    while(changed){
      changed=false;
      for(const block of project.blocks){
        if(group.blockIDs.includes(block.id)||!structural(block)||block.rects.some(r=>r[0]!==group.sourcePage))continue;
        const box=bounds([block],group.sourcePage)!;
        const horizontal=Math.min(box.right,group.box.right)-Math.max(box.left,group.box.left);
        const gap=Math.max(0,box.bottom-group.box.top,group.box.bottom-box.top);
        if(horizontal<=0||gap>18)continue;
        const gapBottom=Math.min(group.box.top,box.top),gapTop=Math.max(group.box.bottom,box.bottom);
        const barrier=gap>1&&project.blocks.some(b=>!group.blockIDs.includes(b.id)&&b!==block&&!structural(b)&&
          ['body','heading','reference'].includes(b.kind)&&b.rects.some(r=>r[0]===group.sourcePage&&r[2]>=gapBottom&&r[4]<=gapTop&&
            Math.min(r[3],group.box.right)>Math.max(r[1],group.box.left)));
        if(barrier)continue;
        group.box=union(group.box,box);group.blockIDs.push(block.id);changed=true;
      }
    }
  }
  // Overlapping table fragments are one crop even when prose/list nodes interrupt them.
  let merged=true;
  while(merged){
    merged=false;
    outer:for(let i=0;i<groups.length;i++)for(let j=i+1;j<groups.length;j++){
      const a=groups[i],b=groups[j];if(a.sourcePage!==b.sourcePage)continue;
      const tableLike=(g:GraphicGroup)=>g.family==='table'||g.family==='algorithm';
      if(a.family!==b.family&&!(tableLike(a)&&tableLike(b)))continue;
      if(a.label&&b.label&&a.label!==b.label&&a.family!=='algorithm'&&b.family!=='algorithm')continue;
      const x=Math.min(a.box.right,b.box.right)-Math.max(a.box.left,b.box.left),y=Math.min(a.box.top,b.box.top)-Math.max(a.box.bottom,b.box.bottom);
      if(x<=1||y<=1)continue;
      a.box=union(a.box,b.box);a.blockIDs=[...new Set([...a.blockIDs,...b.blockIDs])];
      if(b.family==='algorithm')a.family='algorithm';a.label ||= b.label;
      groups.splice(j,1);merged=true;break outer;
    }
  }
  // A title/list-only algorithm still needs the original full-width framing rules.
  for(const group of groups.filter(g=>g.family==='algorithm')){
    const candidates=project.blocks.filter(b=>b.kind==='body'&&!algorithmLine(b)&&!title(b)&&!b.frontMatter&&b.source.length>80)
      .flatMap(b=>b.rects).filter(r=>r[0]===group.sourcePage&&Math.abs(r[1]-group.box.left)<12&&r[3]>=group.box.right-2&&
        (r[2]>=group.box.top||r[4]<=group.box.bottom))
      .sort((a,b)=>Math.max(0,a[2]-group.box.top,group.box.bottom-a[4])-Math.max(0,b[2]-group.box.top,group.box.bottom-b[4]));
    const column=candidates[0];
    const crossesNeighbor=column&&groups.some(other=>other!==group&&other.sourcePage===group.sourcePage&&
      Math.min(other.box.top,group.box.top)>Math.max(other.box.bottom,group.box.bottom)&&
      other.box.left>=group.box.right-2&&other.box.left<column[3]);
    if(column&&!crossesNeighbor&&Math.max(0,column[2]-group.box.top,group.box.bottom-column[4])<140)
      group.box={...group.box,left:Math.min(group.box.left,column[1]),right:Math.max(group.box.right,column[3])};
  }
  // Claim a prose block only if ALL its rectangles are covered. Never drop its other page/column.
  for(const block of project.blocks){
    if(block.kindEdited||block.frontMatter||block.kind==='reference'||block.sourceFlowClass==='excluded'||!block.rects.length)continue;
    if(groups.some(g=>g.blockIDs.includes(block.id)))continue;
    if(!block.rects.every(r=>groups.some(g=>g.sourcePage===r[0]&&contains(g.box,r))))continue;
    const owners=new Set(block.rects.map(r=>groups.filter(g=>g.sourcePage===r[0]&&contains(g.box,r))
      .sort((a,b)=>(a.box.right-a.box.left)*(a.box.top-a.box.bottom)-(b.box.right-b.box.left)*(b.box.top-b.box.bottom))[0]));
    for(const group of owners)group.blockIDs.push(block.id);
  }
  for(const group of groups){
    group.blockIDs.sort((a,b)=>byID.get(a)!.i-byID.get(b)!.i);group.anchorID=group.blockIDs[0];
  }
  return groups.sort((a,b)=>a.sourcePage-b.sourcePage||byID.get(a.anchorID)!.i-byID.get(b.anchorID)!.i);
}

/** Derived ownership changes no saved wording, coordinates, IDs, or manual classifications. */
export function applyGraphicRegions(project:Project):{changed:boolean;groups:GraphicGroup[]} {
  const groups=graphicGroups(project),owners=new Map<string,NonNullable<Block['originalGraphic']>>();
  for(const g of groups)for(const id of g.blockIDs)if(!owners.has(id))owners.set(id,{anchorID:g.anchorID,family:g.family});
  let changed=false;
  for(const b of project.blocks){
    const next=b.kindEdited?undefined:owners.get(b.id);
    if(next&&b.kind!=='caption'&&isCaption(b)){b.kind='caption';changed=true;}
    if(JSON.stringify(b.originalGraphic)!==JSON.stringify(next)){changed=true;if(next)b.originalGraphic=next;else delete b.originalGraphic;}
  }
  return {changed,groups};
}
