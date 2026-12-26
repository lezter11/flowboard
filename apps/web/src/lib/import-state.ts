import type { CommitImportInput, ImportRow, ImportState, ImportStatus, PersonDisplay } from '@flowboard/contracts';
import { formatPersonName } from './person-name.ts';
import { ApiError } from './api.ts';
import { createRetainedCommand } from './retained-command.ts';
import { setUnsaved } from './unsaved.ts';
export const importProcessing = (state:ImportState) => ['uploaded','validating','committing'].includes(state);
export function importStateText(state:ImportState) {return {uploaded:'File uploaded. Waiting to be checked.',validating:'Checking your file. No cards added yet.',invalid:'Some rows need fixing. No cards added.',ready:'Preview ready. Confirm to add the cards.',committing:'Adding your cards. Waiting for the result.',committed:'Import finished.',failed:'Import failed. Check the rows below before you try again.',cancelled:'Preview cancelled.',expired:'Preview expired. Upload the file again.'}[state];}
export function importRowsPage(status:ImportStatus,expected:Pick<ImportStatus,'id'|'version'|'state'|'previewDigest'>) {
  if(status.id!==expected.id || status.version!==expected.version || status.state!==expected.state || status.previewDigest!==expected.previewDigest) throw new ApiError(409,'STALE_CURSOR','The import changed. Reload its current preview.');
  return {data:status.rows.map((row)=>({...row,id:String(row.rowNumber)})),nextCursor:status.nextCursor};
}
export const importMappingValue=(mappings:Record<string,string>,source:string)=>Object.hasOwn(mappings,source)&&typeof mappings[source]==='string'?mappings[source]!:'';
export const unknownImportStatuses=(rows:ImportRow[])=>[...new Set(rows.filter((row)=>row.errors.some((e)=>e.code==='UNRECOGNIZED_STATUS')).map((row)=>row.status).filter((s):s is string=>!!s))];
export const importedCardHref=(boardId:string,row:Pick<ImportRow,'cardId'>)=>row.cardId?`/board?id=${encodeURIComponent(boardId)}&card=${encodeURIComponent(row.cardId)}`:null;
export const importRowLabel=(row:Pick<ImportRow,'title'|'rowNumber'|'contentRedacted'>)=>row.contentRedacted?`Open card from row ${row.rowNumber}`:row.title||`Untitled source row ${row.rowNumber}`;
export function createImportSessions(){
  const sessions=new Map<string,ReturnType<typeof make>>();
  function make(key:string){let draft:{mappings:Record<string,string>;commit:CommitImportInput|null}={mappings:{},commit:null};const listeners=new Set<()=>void>();const command=createRetainedCommand<CommitImportInput>();return {command,get:()=>draft,subscribe:(fn:()=>void)=>{listeners.add(fn);return()=>{listeners.delete(fn);};},update(patch:Partial<typeof draft>){draft={...draft,...structuredClone(patch)};setUnsaved(key,!!draft.commit||Object.keys(draft.mappings).length>0);listeners.forEach((fn)=>fn());}};}
  return {forBatch(actorId:string,id:string){const key=`import:${JSON.stringify([actorId,id])}`;let found=sessions.get(key);if(!found){found=make(key);sessions.set(key,found);}return found;}};
}
export const importSessions=createImportSessions();

export function importReceiptActors(status:ImportStatus){return {uploader:status.createdBy?formatPersonName(status.createdBy,'Former project member'):status.createdById?'Former project member':'Unknown uploader',confirmer:status.committedBy?formatPersonName(status.committedBy,'Former project member'):status.committedById?'Former project member':status.state==='committed'?'Unknown confirmer':null};}
/** Names for the assignees of a row. Someone who has left since the preview is named as such; an id is never shown. */
export function importAssigneeNames(ids:readonly string[],people:readonly PersonDisplay[]|undefined){return ids.map((id)=>{const person=people?.find((p)=>p.id===id);return person?formatPersonName(person,'Project member'):people?'Former project member':'…';}).join(', ');}
