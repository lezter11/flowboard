'use client';

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type DragEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { FinalizedImage } from '@flowboard/contracts';
import { currentSessionActor } from '@/lib/session-identity';
import { discardRefusedRows } from '@/lib/feed-state';
import { usePollKeys } from '@/components/polling';
import { api, ApiError } from '@/lib/api';
import { describeError, describeUploadError } from '@/lib/errors';
import { browserEnv, prepareImage } from '@/lib/image-prepare';
import { createUploadStore, type UploadItem } from '@/lib/image-uploads';
import { can, type Role } from '@/lib/roles';
import { useSession } from '@/lib/session';
import { DialogLayer } from '@/components/ui/dialog-layer';
import { AddToCard } from './card-additions';
import { Icon } from '@/components/ui/icon';
import { useToast } from '@/components/ui/toasts';

const MAX_IMAGES = 10;
const ACCEPT = 'image/png,image/jpeg,image/webp';
/** The API's /thumbnail currently returns the full image (same bytes as /content), so one download serves tile and viewer. */
const imagesKey = (cardId: string,actorId:string) => ['card-images', cardId,actorId] as const;

// One queue for the whole app, so an upload survives the drawer re-mounting when the card's version changes.
let queryClientRef: ReturnType<typeof useQueryClient> | null = null;
const stores=new Map<string,ReturnType<typeof createUploadStore>>();
function uploadsFor(actorId:string){let store=stores.get(actorId);if(!store){store=createUploadStore({
  isActive:()=>!!actorId&&currentSessionActor()===actorId,
  prepare: (file) => prepareImage(file, browserEnv),
  createUpload: async (cardId, input, key) => (await api.createImageUpload(cardId, input as never, key)).data,
  putContent: (id, blob, opts) => api.putImageContent(id, blob, opts),
  finalize: (id, key) => api.finalizeImageUpload(id, key),
  cancel: (id) => api.cancelImageUpload(id),
  describe: describeUploadError,
  onFinalized: (cardId, boardId) => refreshImages(queryClientRef, actorId, cardId, boardId),
});stores.set(actorId,store);}return store;}

// Uploads finish even when the card drawer has already closed.
function refreshImages(client: typeof queryClientRef, actorId: string, cardId: string, boardId: string) {
  if (!client || currentSessionActor() !== actorId) return;
  for (const queryKey of [imagesKey(cardId, actorId), ['card', cardId, actorId], ['card-activity', cardId, actorId], ['board', boardId]]) {
    void client.invalidateQueries({ queryKey });
  }
}

const labelOf = (filename: string) => filename.replace(/\.[A-Za-z0-9]{1,5}$/, '').replace(/[_-]+/g, ' ').trim() || 'Image';
const sizeOf = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

/** Fetches a private image through the authenticated API and exposes it as an object URL that is revoked on cleanup. */
function useImageUrl(imageId: string, enabled: boolean) {
  const {state}=useSession();const actorId=state.status==='ready'?state.session.actor.id:'';const client=useQueryClient();
  const key=useMemo(()=>['image-blob',imageId,actorId] as const,[imageId,actorId]);
  const blob = useQuery({ queryKey:key, queryFn: () => api.fetchImageBlob(imageId, 'content'), enabled:enabled&&!!actorId, staleTime: Infinity, gcTime: 120_000, retry: (n, e) => !(e instanceof ApiError && [401, 403, 404].includes(e.status)) && n < 1 });
  // Pictures never change once added, so they are not fetched again. The polled gallery list drops them when access ends.
  useEffect(()=>{discardRefusedRows(client,key,blob.error);},[client,key,blob.error]);
  const denied=blob.error instanceof ApiError&&[401,403,404].includes(blob.error.status);
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!blob.data||denied||!actorId) { setUrl(null); return; }
    const made = URL.createObjectURL(blob.data);
    setUrl(made);
    return () => URL.revokeObjectURL(made);
  }, [blob.data,denied,actorId]);
  return { url:denied||!actorId?null:url, error: blob.isError, loading: blob.isPending && enabled };
}

function Tile({ image, canRemove, onOpen, onRemove }: { image: FinalizedImage; canRemove: boolean; onOpen: () => void; onRemove: () => void }) {
  const ref = useRef<HTMLLIElement>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    const node = ref.current; if (!node) return;
    if (typeof IntersectionObserver === 'undefined') { setNear(true); return; }
    const observer = new IntersectionObserver((entries) => { if (entries.some((e) => e.isIntersecting)) { setNear(true); observer.disconnect(); } }, { rootMargin: '200px' });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  const { url, error, loading } = useImageUrl(image.id, near);
  const label = labelOf(image.filename);
  return (
    <li ref={ref} className="image-tile">
      <button type="button" className="btn ghost image-open" onClick={onOpen} aria-label={`Open image ${label}`}>
        {url && <img src={url} alt={label} decoding="async" />}
        {!url && <span className="image-placeholder" aria-hidden="true">{error ? <Icon name="alert" /> : loading ? '' : <Icon name="image" />}</span>}
        <span className="image-shade" />
        <span className="image-lock"><Icon name="lock" />Private</span>
        <span className="image-label">{label}</span>
      </button>
      {error && <span className="image-error" role="status">Could not load</span>}
      {canRemove && <button className="icon-btn image-remove" type="button" onClick={onRemove} aria-label={`Remove image ${label}`}><Icon name="x" /></button>}
    </li>
  );
}

function Lightbox({ images, index, onIndex, onClose }: { images: FinalizedImage[]; index: number; onIndex: (i: number) => void; onClose: () => void }) {
  const image = images[index]!;
  const { url, error, loading } = useImageUrl(image.id, true);
  const label = labelOf(image.filename);
  const go = (delta: number) => onIndex((index + delta + images.length) % images.length);
  return (
    <DialogLayer open onClose={onClose} labelledBy="lightboxTitle" className="lightbox">
      <div className="lightbox-body" onKeyDown={(e) => { if (e.key === 'ArrowLeft') { e.preventDefault(); go(-1); } else if (e.key === 'ArrowRight') { e.preventDefault(); go(1); } }}>
        <div className="lightbox-head">
          <div><h2 id="lightboxTitle">{label}</h2><p>{index + 1} of {images.length} · {sizeOf(image.byteLength)}{image.width && image.height ? ` · ${image.width}×${image.height}` : ''}</p></div>
          <button className="icon-btn dialog-close" type="button" data-autofocus onClick={onClose} aria-label="Close image viewer"><Icon name="x" /></button>
        </div>
        <div className="lightbox-stage">
          {images.length > 1 && <button className="icon-btn lightbox-nav prev" type="button" onClick={() => go(-1)} aria-label="Previous image"><Icon name="arrow-left" /></button>}
          {url && <img src={url} alt={label} width={image.width ?? undefined} height={image.height ?? undefined} />}
          {!url && <p role="status">{error ? 'This image could not be loaded.' : loading ? 'Loading…' : ''}</p>}
          {images.length > 1 && <button className="icon-btn lightbox-nav next" type="button" onClick={() => go(1)} aria-label="Next image"><Icon name="arrow-right" /></button>}
        </div>
        <div className="lightbox-foot">{url && <a className="btn sm" href={url} download={image.filename}><Icon name="download" />Download</a>}<span className="hint"><Icon name="lock" />Private to this project.{images.length > 1 && ' Use the arrow keys to move between images.'}</span></div>
      </div>
    </DialogLayer>
  );
}

/** Images section of the card drawer: gallery, upload queue, viewer and removal. */
export function CardImages({ cardId, boardId, role, count }: { cardId: string; boardId: string; role: Role; count: number }) {
  const queryClient = useQueryClient();
  queryClientRef = queryClient;
  const toast = useToast();
  const { state } = useSession();
  const actorId = state.status === 'ready' ? state.session.actor.id : '';
  const mayUpload = !!actorId&&can(role, 'edit');
  const store=useMemo(()=>uploadsFor(actorId),[actorId]);
  const privileged = role === 'owner' || role === 'manager';

  const galleryKey=useMemo(()=>imagesKey(cardId,actorId),[cardId,actorId]);
  const list=useQuery({queryKey:galleryKey,queryFn:async()=>(await api.listCardImages(cardId)).data,enabled:!!actorId,retry:false});
  usePollKeys([galleryKey],!!actorId);
  useEffect(()=>{discardRefusedRows(queryClient,galleryKey,list.error);},[queryClient,galleryKey,list.error]);
  const denied=list.error instanceof ApiError&&[401,403,404].includes(list.error.status);
  const images=useMemo(()=>!actorId||denied?[]:list.data?.items??[],[actorId,denied,list.data]);
  const canUpload=mayUpload&&list.isSuccess&&!denied;
  const uploads = useSyncExternalStore((fn) => store.subscribe(cardId, fn), () => store.get(cardId), () => store.get(cardId));
  const [viewing, setViewing] = useState<number | null>(null);
  const [removing, setRemoving] = useState<FinalizedImage | null>(null);
  const [removeError, setRemoveError] = useState('');
  const [removeBusy, setRemoveBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [drag, setDrag] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  const unavailable = list.error instanceof ApiError && list.error.status === 503 && list.error.code === 'CONFIG_ERROR';
  const total = (list.data?.totalCount??count) + uploads.filter((u) => u.status !== 'failed').length;
  const room = Math.max(0, MAX_IMAGES - total);

  const addFiles = useCallback((files: File[]) => {
    const list = files.filter((f) => f.type.startsWith('image/') || /\.(png|jpe?g|webp)$/i.test(f.name));
    if (list.length === 0) { setNotice('Only PNG, JPEG and WebP images can be added.'); return; }
    const free = Math.max(0, MAX_IMAGES - (images.length + store.activeCount(cardId)));
    if (free === 0) { setNotice('This card already has 10 images. Remove one to add another.'); return; }
    const take = list.slice(0, free);
    setNotice(take.length < list.length ? `Only ${take.length} of ${list.length} images were added: a card holds at most 10.` : list.length < files.length ? 'Some files were skipped: only PNG, JPEG and WebP images can be added.' : '');
    store.add(cardId, take, boardId);
  }, [cardId, boardId, images.length, store]);

  // Rich clipboard payloads may carry both editable text and an image.
  useEffect(() => {
    if (!canUpload) return;
    const onPaste = (event: ClipboardEvent) => {
      const target = event.target;
      if (event.defaultPrevented || (target instanceof Element && target.closest('input, textarea, [contenteditable="true"]')
        && event.clipboardData?.getData('text/plain'))) return;
      const files = Array.from(event.clipboardData?.files ?? []).filter((f) => f.type.startsWith('image/'));
      if (files.length === 0) return;
      event.preventDefault(); addFiles(files);
    };
    document.addEventListener('paste', onPaste);
    return () => document.removeEventListener('paste', onPaste);
  }, [canUpload, addFiles]);

  const onDrop = (event: DragEvent) => { event.preventDefault(); setDrag(false); addFiles(Array.from(event.dataTransfer.files)); };
  const confirmRemove = async () => {
    if (!removing) return;
    setRemoveBusy(true); setRemoveError('');
    try {
      await api.deleteImage(removing.id, removing.version);
      toast('Image removed', { icon: 'check' });
      setRemoving(null);
      refreshImages(queryClient, actorId, cardId, boardId);
    } catch (error) {
      setRemoveError(describeError(error));
      void queryClient.invalidateQueries({ queryKey: imagesKey(cardId,actorId) });
    } finally { setRemoveBusy(false); }
  };

  const shownCount = list.isSuccess ? images.length : count;
  const [choosing, setChoosing] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const choose = useRef<HTMLButtonElement>(null);
  const empty = images.length === 0 && uploads.length === 0 && !notice && !list.isError && !(list.isPending && count > 0);
  const bare = empty && !choosing;
  useEffect(() => {
    if (!empty || !mayUpload) setChoosing(false);
    else if (choosing) choose.current?.focus();
  }, [choosing, empty, mayUpload]);
  const cancel = () => {
    setChoosing(false);
    requestAnimationFrame(() => trigger.current?.focus());
  };

  if (list.isSuccess && !canUpload && images.length === 0 && uploads.length === 0) return null;
  const addButton = mayUpload && !unavailable && !denied && (
    <>
      <button ref={choose} className="btn sm" type="button" disabled={!canUpload || room === 0} onClick={() => input.current?.click()} title={room === 0 ? 'Remove an image before adding another' : 'You can also paste an image or drop one here'}>
        <Icon name="plus" />Add image
      </button>
      <input ref={input} className="sr-only" type="file" accept={ACCEPT} multiple tabIndex={-1} aria-label="Choose images to add" onChange={(e) => { addFiles(Array.from(e.target.files ?? [])); e.target.value = ''; }} />
    </>
  );
  return (
    <section
      className={`detail-section card-images${bare ? ' is-bare' : ''}${drag ? ' is-dragover' : ''}`} aria-labelledby="imagesHeading"
      onKeyDown={event => { if (choosing && empty && event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); cancel(); } }}
      onDragOver={canUpload ? (e) => { if (!e.dataTransfer.types.includes('Files')) return; e.preventDefault(); setDrag(true); } : undefined}
      onDragLeave={canUpload ? (e) => { if (!(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget))) setDrag(false); } : undefined}
      onDrop={canUpload ? onDrop : undefined}
    >
      <div className="section-head">
        <h2 id="imagesHeading">Images</h2>
        {!bare && <span className="count" aria-label={`${shownCount} of ${MAX_IMAGES} images`}>{shownCount} / {MAX_IMAGES}</span>}
        {!bare && <div className="section-actions">
          {addButton}
          {choosing && empty && <button className="btn sm ghost" type="button" onClick={cancel}>Cancel</button>}
        </div>}
      </div>
      {bare && addButton && <AddToCard action="Image">
        <button className="btn sm" ref={trigger} type="button" disabled={!canUpload} onClick={() => setChoosing(true)}
          onDragOver={event => { if (canUpload && event.dataTransfer.types.includes('Files')) event.preventDefault(); }}
          onDrop={canUpload ? event => { event.stopPropagation(); onDrop(event); } : undefined}>
          <Icon name="image" />Image
        </button>
      </AddToCard>}
      {choosing && empty && <p className="hint">Drop or paste an image, or choose a file.</p>}
      <p className="sr-only" role="status">{notice}</p>
      {notice && <p className="hint" aria-hidden="true"><Icon name="info" />{notice}</p>}

      {uploads.length > 0 && (
        <ul className="upload-list" aria-label="Images being added">
          {uploads.map((u) => <UploadRow key={u.id} item={u} canRetry={canUpload} onCancel={() => store.cancel(cardId, u.id)} onRetry={() => store.retry(cardId, u.id)} />)}
        </ul>
      )}

      {uploads.length > 0 && <p className="hint">Photos are made smaller before they are added, and location details are removed.</p>}
      {list.isPending && count > 0 && <><p className="sr-only" role="status">Loading images…</p><div className="image-grid loading-block" aria-hidden="true">{Array.from({ length: Math.min(count, 3) }, (_, at) => <i key={at} className="bone is-image" />)}</div></>}
      {list.isError && <p className="hint" role="alert"><Icon name="alert" />{unavailable ? 'Image uploads are not available right now.' : describeError(list.error)} {!unavailable && <button className="btn sm" type="button" onClick={() => void list.refetch()}>Try again</button>}</p>}
      {images.length > 0 && (
        <ul className="image-grid" aria-label="Card images">
          {images.map((image, i) => (
            <Tile key={image.id} image={image} canRemove={canUpload && (privileged || image.uploaderId === actorId)} onOpen={() => setViewing(i)} onRemove={() => { setRemoveError(''); setRemoving(image); }} />
          ))}
        </ul>
      )}

      {viewing !== null && images[viewing] && <Lightbox images={images} index={viewing} onIndex={setViewing} onClose={() => setViewing(null)} />}
      <DialogLayer open={!!removing} onClose={() => { if (!removeBusy) setRemoving(null); }} labelledBy="removeImageTitle" describedBy="removeImageCopy" role="alertdialog">
        <div className="dialog-head"><div className="dialog-head-copy"><h2 id="removeImageTitle">Remove this image?</h2></div></div>
        <div className="dialog-body">
          <p id="removeImageCopy" className="confirm-copy">“{removing ? labelOf(removing.filename) : ''}” will be removed from this card. This cannot be undone.</p>
          {removeError && <p className="form-error" role="alert">{removeError}</p>}
        </div>
        <footer className="dialog-foot"><span className="spacer" /><button className="btn" type="button" data-autofocus onClick={() => setRemoving(null)} disabled={removeBusy}>Keep image</button><button className="btn danger" type="button" onClick={() => void confirmRemove()} disabled={removeBusy}>{removeBusy ? 'Removing…' : 'Remove image'}</button></footer>
      </DialogLayer>
    </section>
  );
}

const STATUS_TEXT: Record<UploadItem['status'], string> = { optimising: 'Optimising…', staging: 'Preparing upload…', uploading: 'Uploading…', validating: 'Checking the image…', failed: 'Not added' };

function UploadRow({ item, onCancel, onRetry,canRetry }: { canRetry:boolean;item: UploadItem; onCancel: () => void; onRetry: () => void }) {
  const failed = item.status === 'failed';
  return (
    <li className={`upload-row${failed ? ' is-failed' : ''}`}>
      <div className="upload-row-main">
        <strong title={item.name}>{item.name}</strong>
        <span className="upload-state">{failed ? item.error : STATUS_TEXT[item.status]}{!failed && item.note && item.status !== 'optimising' ? ` · ${item.note}` : ''}</span>
        {!failed && item.status === 'uploading' && (
          <div className="upload-progress"><span className="progress-track" role="progressbar" aria-label={`Uploading ${item.name}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(item.progress * 100)}><i style={{ transform: `scaleX(${Math.max(0.02, item.progress)})` }} /></span><span>{Math.round(item.progress * 100)}%</span></div>
        )}
      </div>
      {failed && item.retryable && <button className="btn sm" type="button" disabled={!canRetry} onClick={onRetry}>Try again</button>}
      <button className="btn sm" type="button" onClick={onCancel} disabled={!item.canCancel} aria-label={failed ? `Dismiss ${item.name}` : `Cancel adding ${item.name}`}>{failed ? 'Dismiss' : 'Cancel'}</button>
    </li>
  );
}
