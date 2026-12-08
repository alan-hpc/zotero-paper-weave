import type { Block, ListInfo, TextRange } from './model';

const bullet=/^[•●◦▪▫‣∙·]$/u;
const prefix=/^(?:([•●◦▪▫‣∙·])\s*|([-*+])\s+|((?:\(\d+\)|\d+[.)]|\([A-Za-z]\)|[A-Za-z][.)]))\s+)/u;

/** Leading markers are structural; repeated markers in legacy caches are never prose. */
export function withoutListMarkers(text:string,ranges:TextRange[]=[]):{text:string;ranges:TextRange[];removed:number;marker?:string} {
  let offset=text.length-text.trimStart().length,marker:string|undefined;
  while(true) {
    const match=text.slice(offset).match(prefix);
    if(!match)break;
    marker ||= match[1]||match[2]||match[3];offset+=match[0].length;
  }
  return {text:text.slice(offset),removed:offset,marker,ranges:ranges.flatMap(range=>range.end<=offset?[]:
    [{start:Math.max(0,range.start-offset),end:range.end-offset}])};
}
export function listInfo(block:Block):ListInfo|undefined {
  if(block.list||block.listFromPrevious)return block.list||block.listFromPrevious;
  const marker=withoutListMarkers(block.source).marker;
  if(block.sourceType==='listitem'||block.kind==='body'&&marker&&bullet.test(marker))
    return {marker:marker||'•',depth:0,ordered:!!marker&&!bullet.test(marker)&&!/^[-*+]$/u.test(marker)};
}
export function isListMarkerOnly(block:Block):boolean {
  if(block.edited&&block.translation.trim())return false;
  const list=listInfo(block);
  return !!list&&(block.source.trim()===list.marker||!withoutListMarkers(block.source).text.trim());
}

/** SDT can return a list marker and its prose as consecutive rectangles on
 * the same line. Recover the list layout without changing either block ID. */
export function applySeparatedListMarkers(blocks:Block[]):boolean {
  let changed=false;
  for(const [index,block] of blocks.entries()){
    const previous=blocks[index-1];
    const marker=previous?.rects[0],prose=block.rects[0];
    let recovered:ListInfo|undefined;
    if(previous&&marker&&prose&&previous.rects.length===1&&['body','keep'].includes(previous.kind)&&
      !previous.originalGraphic&&!previous.proseGroupAnchor&&isListMarkerOnly(previous)&&block.kind==='body'&&
      !block.kindEdited&&!block.list&&!block.originalGraphic&&!block.proseGroupAnchor&&block.source.trim()&&marker[0]===prose[0]){
      const height=marker[4]-marker[2],proseHeight=prose[4]-prose[2];
      const overlap=Math.min(marker[4],prose[4])-Math.max(marker[2],prose[2]);
      const gap=prose[1]-marker[3];
      if(marker[3]-marker[1]<=height*1.6&&Math.abs(marker[4]-prose[4])<=height*.45&&
        overlap>=Math.min(height,proseHeight)*.75&&gap>=-2&&gap<=height*1.25)
        recovered=listInfo(previous);
    }
    if(JSON.stringify(block.listFromPrevious)===JSON.stringify(recovered))continue;
    changed=true;
    if(recovered)block.listFromPrevious=recovered;else delete block.listFromPrevious;
  }
  return changed;
}
export function listText(block:Block,text:string,ranges:TextRange[]=[]):{text:string;ranges:TextRange[]} {
  return listInfo(block)?withoutListMarkers(text,ranges):{text,ranges};
}
export function canonicalListSource(text:string,ranges:TextRange[],list:ListInfo):{text:string;ranges:TextRange[]} {
  const body=withoutListMarkers(text,ranges),marker=list.marker+' ';
  return {text:marker+body.text,ranges:body.ranges.map(range=>({start:range.start+marker.length,end:range.end+marker.length}))};
}
