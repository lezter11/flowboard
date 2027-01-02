import { rememberSnapshot } from './change-poll.ts';
import { readLiveHeader, tabId, writeHeaders } from './live.ts';
import { allBoardGrants, allPeople } from './group-actions.ts';
import {
  LIVE_TAB_HEADER, SNAPSHOT_HEADER,
  type ChangeCheck,
  type GetSessionResponse,
  type GoogleLinkStartResponse,
  type LogoutResponse,
  type ProjectResponse,
  type ProjectOverviewResponse,
  type ProjectListResponse,
  type ProjectPeopleResponse,
  type ProjectDirectoryResponse,
  type BoardListResponse,
  type CreateColumnInput,
  type CreateInvitationInput,
  type InvitationResponse,
  type InvitationListResponse,
  type InvitationStatus,
  type RevokeInvitationResponse,
  type UpdateColumnInput,
  type ReorderColumnsInput,
  type DeleteColumnInput,
  type BoardResponse,
  type CreateOwnProjectInput,
  type CreateOwnProjectResponse,
  type CreateBoardInput,
  type AcceptInvitationResponse,
  type ImportStatusResponse,
  type CommitImportInput,
  type UpdateImportMappingsInput,
  type UpdateProjectMemberInput,
  type UpdateProjectInput,
  type UpdateProfileInput,
  type UpdateWorkspaceInput,
  type WorkspaceResponse,
  type SaveNameInput,
  type SaveNameResponse,
  type UpdateBoardInput,
  type BoardSnapshotResponse,
  type BoardSnapshotQuery,
  type BoardCardsQuery,
  type MyTasksQuery,
  type CardListResponse,
  type PlacementInput,
  type PlacementResponse,
  type Card,
  type CardResponse,
  type CardSummary,
  type CreateCardInput,
  type UpdateCardInput,
  type MoveCardInput,
  type SoftDeleteCardInput,
  type MutationResponse,
  type CommentListResponse,
  type PostCommentInput,
  type EditCommentInput,
  type DeleteCommentInput,
  type CommentResponse,
  type ActivityListResponse,
  type NotificationListResponse,
  type TrashListResponse,
  type RestoreCardInput,
  type CreateImageUploadInput,
  type ImageUploadResponse,
  type FinalizedImageResponse,
  type FinalizedImageListResponse,
  type ImageGalleryResponse,
  type ActivityFeedQuery,
  type CardPullRequest,
  type ConnectGithubInput,
  type GithubIntegration,
  type GithubSecretResponse,
  type PinBoardResponse,
  type PinnedBoardsResponse,
} from '@flowboard/contracts';

import { practiceAction } from './practice-state.ts';
import { isNetworkFailure, NETWORK_MESSAGE, timeLimited, TIMEOUT_MESSAGE } from './error-codes.ts';

type CardUpdateResponse = Omit<MutationResponse, 'data'> & {
  data: MutationResponse['data'] & Pick<Card, 'documentLinks' | 'duplicateOfCardId'>;
};

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;
  readonly requestId?: string;
  readonly retryAfter?: number | null;
  constructor(
    status: number,
    code: string,
    message: string,
    details?: unknown,
    /** Server request id, shown only as a support reference on server faults. */
    requestId?: string,
    /** Seconds from the Retry-After header, when present. */
    retryAfter?: number | null
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
    this.requestId = requestId;
    this.retryAfter = retryAfter;
  }
}

function generateIdempotencyKey(): string {
  return `idemp_${Date.now()}_${Math.random().toString(36).substring(2, 10)}`;
}

/** Retry-After as whole seconds; HTTP dates are not used by this API. */
function parseRetryAfter(value: string | null): number | null {
  if (!value) return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.ceil(n) : null;
}

/** Whole files need longer than a normal answer: 10 MB in two minutes is a slow phone connection. */
const FILE_LIMIT_MS = 120_000;
/** An upload may take as long as it needs while it still moves. */
const UPLOAD_STALL_MS = 60_000;

/** Downloads a file within the time limit; the limit covers every byte. */
async function download<T>(path: string, read: (response: Response) => Promise<T>): Promise<T> {
  const limit = timeLimited(null, FILE_LIMIT_MS);
  try { return await read(await fetch(path, { credentials: 'same-origin', signal: limit.signal })); }
  catch (error) {
    if (limit.timedOut()) throw new ApiError(0, 'REQUEST_TIMEOUT', TIMEOUT_MESSAGE);
    throw isNetworkFailure(error) ? new ApiError(0, 'NETWORK_ERROR', NETWORK_MESSAGE) : error;
  } finally { limit.done(); }
}

export async function request<T>(path: string, { limitMs, ...options }: RequestInit & { limitMs?: number } = {}): Promise<T> {
  const url = path;
  const started = Date.now();
  const headers = writeHeaders(options);
  
  if (!headers.has('Content-Type') && options.body && typeof options.body === 'string') {
    headers.set('Content-Type', 'application/json');
  }

  // The limit covers the whole answer, not only its first byte.
  const limit = timeLimited(options.signal, limitMs);
  let response: Response;
  let data;
  try {
    response = await fetch(url, { ...options, headers, credentials: 'same-origin', signal: limit.signal });
    const contentType = response.headers.get('content-type');
    data = contentType && contentType.includes('application/json') ? await response.json() : null;
  } catch (error) {
    if (limit.timedOut()) throw new ApiError(0, 'REQUEST_TIMEOUT', TIMEOUT_MESSAGE);
    // "Failed to fetch" / "Load failed" are not sentences for people: one friendly line, status 0 so callers can tell it from a server answer.
    if (isNetworkFailure(error)) throw new ApiError(0, 'NETWORK_ERROR', NETWORK_MESSAGE);
    throw error;
  } finally { limit.done(); }

  if (!response.ok) {
    const errorDetail = data?.error;
    throw new ApiError(
      response.status,
      errorDetail?.code || 'HTTP_ERROR',
      errorDetail?.message || `HTTP request failed with status ${response.status}`,
      errorDetail?.details,
      typeof errorDetail?.requestId === 'string' ? errorDetail.requestId : undefined,
      parseRetryAfter(response.headers.get('retry-after')),
    );
  }

  readLiveHeader(path, response.headers);
  rememberSnapshot(data, response.headers.get(SNAPSHOT_HEADER), started);
  return data as T;
}

/** Raw-bytes PUT with upload progress and cancel. fetch cannot report upload progress, so this one call uses XMLHttpRequest. */
function putBytes(path: string, blob: Blob, opts: { onProgress?: (fraction: number) => void; signal?: AbortSignal }): Promise<ImageUploadResponse> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', path);
    xhr.setRequestHeader(LIVE_TAB_HEADER, tabId());
    xhr.withCredentials = true;
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    let stalled = false; let timer: ReturnType<typeof setTimeout>;
    const moving = () => { clearTimeout(timer); timer = setTimeout(() => { stalled = true; xhr.abort(); }, UPLOAD_STALL_MS); };
    xhr.onloadend = () => clearTimeout(timer);
    moving();
    xhr.upload.onprogress = (event) => { moving(); if (event.lengthComputable) opts.onProgress?.(event.loaded / event.total); };
    xhr.onload = () => {
      let data: { error?: { code?: string; message?: string; details?: unknown } } | null = null;
      try { data = JSON.parse(xhr.responseText); } catch { /* not JSON */ }
      if (xhr.status >= 200 && xhr.status < 300) { resolve(data as unknown as ImageUploadResponse); return; }
      reject(new ApiError(xhr.status, data?.error?.code || 'HTTP_ERROR', data?.error?.message || `HTTP request failed with status ${xhr.status}`, data?.error?.details));
    };
    xhr.onerror = () => reject(new ApiError(0, 'NETWORK_ERROR', NETWORK_MESSAGE));
    xhr.onabort = () => { clearTimeout(timer); reject(stalled ? new ApiError(0, 'REQUEST_TIMEOUT', TIMEOUT_MESSAGE) : new DOMException('Upload cancelled', 'AbortError')); };
    if (opts.signal) { if (opts.signal.aborted) { reject(new DOMException('Upload cancelled', 'AbortError')); return; } opts.signal.addEventListener('abort', () => xhr.abort(), { once: true }); }
    xhr.send(blob);
  });
}

export const api = {
  async checkChanges({ boards, projects, feeds = [] }: { boards: string[]; projects: string[]; feeds?: string[] }) {
    const params = new URLSearchParams();
    if (boards.length) params.set('boards', boards.join(','));
    if (projects.length) params.set('projects', projects.join(','));
    if (feeds.length) params.set('feeds', feeds.join(','));
    return (await request<{ data: ChangeCheck }>('/api/v1/changes' + (params.size ? '?' + params : ''))).data;
  },
  requestForm(command: {boardId:string; action:'settings'|'disable'|'replace'} | {token:string; action:'history'|'submit'; input?:{title:string;description:string;dueDate:string|null}}) {
    return request<{data:{token?:string|null; requests?:Array<{title:string; category:'todo'|'active'|'done'}>}}>('/api/v1/request-forms', {
      method:'POST', body:JSON.stringify(command),
    });
  },
  dailySummary(enabled?: boolean) {
    return request<{data: {available: boolean, enabled: boolean}}>('/api/v1/session/summary',
      enabled === undefined ? {} : {method:'PUT', body:JSON.stringify({enabled, timezone:Intl.DateTimeFormat().resolvedOptions().timeZone})});
  },
  guides() { return request<{data: import("@flowboard/contracts").GuidesResponse}>("/api/v1/me/guides"); },
  saveGuide(id: import("@flowboard/contracts").GuideId, outcome: import("./guide-state").Outcome) {
    return request<{data: {available: boolean}}>("/api/v1/me/guides/" + encodeURIComponent(id), { method: "PUT", body: JSON.stringify({ outcome }) });
  },
  listPinnedBoards(signal: AbortSignal): Promise<PinnedBoardsResponse> {
    return request<PinnedBoardsResponse>('/api/v1/me/pinned-boards', { signal });
  },
  pinBoard(boardId: string): Promise<PinBoardResponse> {
    return request<PinBoardResponse>(`/api/v1/me/pinned-boards/${encodeURIComponent(boardId)}`, { method: 'PUT' });
  },
  async unpinBoard(boardId: string): Promise<void> {
    await request<void>(`/api/v1/me/pinned-boards/${encodeURIComponent(boardId)}`, { method: 'DELETE' });
  },
  async startGoogleAccountLink(): Promise<GoogleLinkStartResponse> {
    return request<GoogleLinkStartResponse>('/api/v1/auth/google/link', { method: 'POST' });
  },
  /** First and last name (B-16). Setting a value is idempotent, so no Idempotency-Key. */
  async saveName(input: SaveNameInput): Promise<SaveNameResponse> {
    return request<SaveNameResponse>('/api/v1/session/name', { method: 'PATCH', body: JSON.stringify(input) });
  },
  /** Own display name only. Setting a value is idempotent, so no Idempotency-Key. */
  async updateProfile(input: UpdateProfileInput): Promise<void> {
    await request<unknown>('/api/v1/session/profile', { method: 'PATCH', body: JSON.stringify(input) });
  },
  async updateWorkspace(workspaceId:string,input:UpdateWorkspaceInput):Promise<WorkspaceResponse> {
    return request(`/api/v1/workspaces/${encodeURIComponent(workspaceId)}`,{method:'PATCH',body:JSON.stringify(input)});
  },
  // Card images (private; bytes only ever travel through these authenticated calls)
  async createImageUpload(cardId: string, input: CreateImageUploadInput, idempotencyKey?: string): Promise<ImageUploadResponse> {
    return request<ImageUploadResponse>(`/api/v1/cards/${encodeURIComponent(cardId)}/image-uploads`, { method: 'POST', headers: { 'Idempotency-Key': idempotencyKey || generateIdempotencyKey() }, body: JSON.stringify(input) });
  },
  putImageContent(uploadId: string, blob: Blob, opts: { onProgress?: (fraction: number) => void; signal?: AbortSignal } = {}): Promise<ImageUploadResponse> {
    return putBytes(`/api/v1/image-uploads/${encodeURIComponent(uploadId)}/content`, blob, opts);
  },
  async finalizeImageUpload(uploadId: string, idempotencyKey?: string): Promise<FinalizedImageResponse> {
    return request<FinalizedImageResponse>(`/api/v1/image-uploads/${encodeURIComponent(uploadId)}/finalize`, { method: 'POST', headers: { 'Idempotency-Key': idempotencyKey || generateIdempotencyKey() }, body: '{}' });
  },
  async cancelImageUpload(uploadId: string): Promise<ImageUploadResponse> {
    return request<ImageUploadResponse>(`/api/v1/image-uploads/${encodeURIComponent(uploadId)}`, { method: 'DELETE' });
  },
  async listCardImages(cardId: string): Promise<ImageGalleryResponse> {
    return request<ImageGalleryResponse>(`/api/v1/cards/${encodeURIComponent(cardId)}/images`);
  },
  /** Image bytes as a Blob. The caller turns it into an object URL and revokes it; no image URL is ever put on the page. */
  async fetchImageBlob(imageId: string, kind: 'content' | 'thumbnail' = 'content'): Promise<Blob> {
    return download(`/api/v1/images/${encodeURIComponent(imageId)}/${kind}`, async (response) => {
    if (!response.ok) {
      let body: { error?: { code?: string; message?: string } } | null = null;
      try { body = await response.json(); } catch { /* not JSON */ }
      throw new ApiError(response.status, body?.error?.code || 'HTTP_ERROR', body?.error?.message || `HTTP request failed with status ${response.status}`);
    }
    return response.blob();
    });
  },
  async deleteImage(imageId: string, expectedVersion: number, idempotencyKey?: string): Promise<void> {
    await request<unknown>(`/api/v1/images/${encodeURIComponent(imageId)}`, { method: 'DELETE', headers: { 'Idempotency-Key': idempotencyKey || generateIdempotencyKey() }, body: JSON.stringify({ expectedVersion }) });
  },
  /** Leave a project you joined. One Idempotency-Key per confirmed attempt. */
  async leaveProject(projectId: string, idempotencyKey: string): Promise<void> {
    await request<unknown>(`/api/v1/projects/${encodeURIComponent(projectId)}/leave`, { method: 'POST', headers: { 'Idempotency-Key': idempotencyKey }, body: '{}' });
  },
  async deleteSample(projectId: string, name: string, key: string): Promise<void> {
    await request<unknown>(`/api/v1/projects/${encodeURIComponent(projectId)}`, {
      method: 'DELETE', headers: { 'Idempotency-Key': key }, body: JSON.stringify({ name }),
    });
  },
  async archiveProject(projectId: string, expectedVersion: number, idempotencyKey?: string): Promise<void> {
    await request<unknown>(`/api/v1/projects/${encodeURIComponent(projectId)}/archive`, { method: 'POST', headers: { 'Idempotency-Key': idempotencyKey || generateIdempotencyKey() }, body: JSON.stringify({ expectedVersion }) });
  },
  async reopenProject(projectId: string, expectedVersion: number, idempotencyKey?: string): Promise<void> {
    await request<unknown>(`/api/v1/projects/${encodeURIComponent(projectId)}/reopen`, { method: 'POST', headers: { 'Idempotency-Key': idempotencyKey || generateIdempotencyKey() }, body: JSON.stringify({ expectedVersion }) });
  },


  // Session & Auth
  async getSession(): Promise<GetSessionResponse> {
    return request<GetSessionResponse>('/api/v1/session');
  },

  /** Remembers where the user was. PUT last-location needs no Idempotency-Key; callers ignore failures. */
  async putLastLocation(projectId: string, boardId: string | null): Promise<void> {
    await request<unknown>('/api/v1/session/last-location', {
      method: 'PUT',
      body: JSON.stringify({ projectId, boardId }),
    });
  },

  /** Ends every browser session of the signed-in person, this one included. */
  async logoutEverywhere(): Promise<void> {
    await request<unknown>('/api/v1/session/logout-everywhere', { method: 'POST' });
  },

  async logout(): Promise<LogoutResponse> {
    return request<LogoutResponse>('/api/v1/session/logout', {
      method: 'POST',
    });
  },

  // Projects
  async listAccessibleProjects(options:{cursor?:string;limit?:number;signal?:AbortSignal}={}):Promise<ProjectListResponse> {
    const query=new URLSearchParams({limit:String(options.limit??50)});if(options.cursor)query.set('cursor',options.cursor);
    return request(`/api/v1/projects?${query}`,{signal:options.signal});
  },
  async listProjects(workspaceId: string): Promise<ProjectListResponse> {
    return request<ProjectListResponse>(`/api/v1/workspaces/${encodeURIComponent(workspaceId)}/projects`);
  },

  /** Creates a project the caller owns. The server picks the container; the caller never names one. One Idempotency-Key per attempt. */
  async createOwnProject(input: CreateOwnProjectInput, idempotencyKey: string): Promise<CreateOwnProjectResponse> {
    return request<CreateOwnProjectResponse>('/api/v1/projects', {
      method: 'POST',
      headers: { 'Idempotency-Key': idempotencyKey },
      body: JSON.stringify(input),
    });
  },

  async createBoard(projectId: string, input: CreateBoardInput, idempotencyKey?: string): Promise<BoardResponse> {
    const result = await request<BoardResponse>(`/api/v1/projects/${encodeURIComponent(projectId)}/boards`, {
      method: 'POST',
      headers: { 'Idempotency-Key': idempotencyKey || generateIdempotencyKey() },
      body: JSON.stringify(input),
    });
    practiceAction({ type: 'board', projectId, boardId: result.data.id });
    return result;
  },

  async getProjectOverview(projectId: string): Promise<ProjectOverviewResponse> {
    return request<ProjectOverviewResponse>(`/api/v1/projects/${encodeURIComponent(projectId)}/overview`);
  },

  async updateProject(projectId: string, input: UpdateProjectInput, idempotencyKey?: string): Promise<ProjectResponse> {
    return request<ProjectResponse>(`/api/v1/projects/${encodeURIComponent(projectId)}`, {
      method: 'PATCH',
      headers: { 'Idempotency-Key': idempotencyKey || generateIdempotencyKey() },
      body: JSON.stringify(input),
    });
  },

  async createColumn(boardId: string, input: CreateColumnInput, idempotencyKey?: string): Promise<unknown> {
    const result = await request(`/api/v1/boards/${encodeURIComponent(boardId)}/columns`, { method: 'POST', headers: { 'Idempotency-Key': idempotencyKey || generateIdempotencyKey() }, body: JSON.stringify(input) });
    practiceAction({ type: 'columns', boardId });
    return result;
  },
  async updateColumn(boardId: string, columnId: string, input: UpdateColumnInput, idempotencyKey?: string): Promise<unknown> {
    const result = await request(`/api/v1/boards/${encodeURIComponent(boardId)}/columns/${encodeURIComponent(columnId)}`, { method: 'PATCH', headers: { 'Idempotency-Key': idempotencyKey || generateIdempotencyKey() }, body: JSON.stringify(input) });
    practiceAction({ type: 'columns', boardId });
    return result;
  },
  async reorderColumns(boardId: string, input: ReorderColumnsInput, idempotencyKey?: string): Promise<unknown> {
    const result = await request(`/api/v1/boards/${encodeURIComponent(boardId)}/columns/reorder`, { method: 'POST', headers: { 'Idempotency-Key': idempotencyKey || generateIdempotencyKey() }, body: JSON.stringify(input) });
    practiceAction({ type: 'columns', boardId });
    return result;
  },
  async deleteColumn(boardId: string, columnId: string, input: DeleteColumnInput, idempotencyKey?: string): Promise<unknown> {
    const result = await request(`/api/v1/boards/${encodeURIComponent(boardId)}/columns/${encodeURIComponent(columnId)}`, { method: 'DELETE', headers: { 'Idempotency-Key': idempotencyKey || generateIdempotencyKey() }, body: JSON.stringify(input) });
    practiceAction({ type: 'columns', boardId });
    return result;
  },

  async updateBoard(boardId: string, input: UpdateBoardInput, idempotencyKey?: string): Promise<BoardResponse> {
    return request<BoardResponse>(`/api/v1/boards/${encodeURIComponent(boardId)}`, {
      method: 'PATCH',
      headers: { 'Idempotency-Key': idempotencyKey || generateIdempotencyKey() },
      body: JSON.stringify(input),
    });
  },

  async getProject(projectId: string): Promise<ProjectResponse> {
    return request<ProjectResponse>(`/api/v1/projects/${encodeURIComponent(projectId)}`);
  },

  async createInvitation(projectId: string, input: CreateInvitationInput, idempotencyKey?: string): Promise<InvitationResponse> {
    const result = await request<InvitationResponse>(`/api/v1/projects/${encodeURIComponent(projectId)}/invitations`, { method: 'POST', headers: { 'Idempotency-Key': idempotencyKey || generateIdempotencyKey() }, body: JSON.stringify(input) });
    practiceAction({ type: 'invite', projectId });
    return result;
  },
  async listInvitations(projectId: string, options: { cursor?: string; limit?: number; status?: InvitationStatus; signal?: AbortSignal } = {}): Promise<InvitationListResponse> {
    const query = new URLSearchParams({ limit: String(options.limit ?? 50) });
    if (options.cursor) query.set('cursor', options.cursor);
    if (options.status) query.set('status', options.status);
    return request<InvitationListResponse>(`/api/v1/projects/${encodeURIComponent(projectId)}/invitations?${query}`, { signal: options.signal });
  },
  async resendInvitation(projectId: string, invitationId: string, idempotencyKey?: string): Promise<InvitationResponse> {
    return request<InvitationResponse>(`/api/v1/projects/${encodeURIComponent(projectId)}/invitations/${encodeURIComponent(invitationId)}/resend`, { method: 'POST', headers: { 'Idempotency-Key': idempotencyKey || generateIdempotencyKey() }, body: '{}' });
  },
  async revokeInvitation(projectId: string, invitationId: string, idempotencyKey?: string): Promise<RevokeInvitationResponse> {
    return request<RevokeInvitationResponse>(`/api/v1/projects/${encodeURIComponent(projectId)}/invitations/${encodeURIComponent(invitationId)}/revoke`, { method: 'POST', headers: { 'Idempotency-Key': idempotencyKey || generateIdempotencyKey() }, body: '{}' });
  },

  async acceptInvitation(token: string, idempotencyKey?: string): Promise<AcceptInvitationResponse> {
    return request<AcceptInvitationResponse>('/api/v1/invitations/accept', {
      method: 'POST',
      headers: { 'Idempotency-Key': idempotencyKey || generateIdempotencyKey() },
      body: JSON.stringify({ token }),
    });
  },

  async createImport(boardId: string, file: File, defaultColumnId: string): Promise<ImportStatusResponse> {
    const form = new FormData();
    form.set('file', file);
    form.set('defaultColumnId', defaultColumnId);
    return request<ImportStatusResponse>(`/api/v1/boards/${encodeURIComponent(boardId)}/imports`, { method: 'POST', body: form, limitMs: FILE_LIMIT_MS });
  },

  async getImportStatus(importId:string, options:{limit?:number;cursor?:string;signal?:AbortSignal}={}):Promise<ImportStatusResponse> {
    const query=new URLSearchParams({limit:String(options.limit??50)});
    if(options.cursor) query.set('cursor',options.cursor);
    return request(`/api/v1/imports/${encodeURIComponent(importId)}?${query}`,{signal:options.signal});
  },
  async updateImportMappings(importId:string,input:UpdateImportMappingsInput):Promise<ImportStatusResponse> {
    const mappingEntries=[...Object.entries(input.mappings).map(([sourceStatus,columnId])=>({sourceStatus,columnId})),...(input.mappingEntries??[])];
    return request(`/api/v1/imports/${encodeURIComponent(importId)}/mappings`,{method:'POST',body:JSON.stringify({mappings:{},mappingEntries,expectedVersion:input.expectedVersion})});
  },
  async getImportReport(importId:string):Promise<Blob> {
    return download(`/api/v1/imports/${encodeURIComponent(importId)}/report`,async(response)=>{
    if(!response.ok){const payload=await response.json().catch(()=>null);throw new ApiError(response.status,payload?.error?.code??'HTTP_ERROR','Could not download the import report.');}
    if(!response.headers.get('content-type')?.toLowerCase().startsWith('text/csv')) throw new ApiError(502,'INVALID_RESPONSE','The import report was not a CSV file.');
    return response.blob();
    });
  },

  async commitImport(importId: string, input: CommitImportInput, idempotencyKey?: string): Promise<ImportStatusResponse> {
    return request<ImportStatusResponse>(`/api/v1/imports/${encodeURIComponent(importId)}/commit`, {
      method: 'POST',
      headers: { 'Idempotency-Key': idempotencyKey || generateIdempotencyKey() },
      body: JSON.stringify(input),
    });
  },

  async cancelImport(importId: string): Promise<void> {
    await request<unknown>(`/api/v1/imports/${encodeURIComponent(importId)}`, { method: 'DELETE' });
  },

  async updateProjectMember(projectId: string, userId: string, input: UpdateProjectMemberInput, idempotencyKey?: string): Promise<void> {
    await request<unknown>(`/api/v1/projects/${encodeURIComponent(projectId)}/members/${encodeURIComponent(userId)}`, {
      method: 'PATCH',
      headers: { 'Idempotency-Key': idempotencyKey || generateIdempotencyKey() },
      body: JSON.stringify(input),
    });
  },

  async removeProjectMember(projectId: string, userId: string, idempotencyKey?: string): Promise<void> {
    await request<unknown>(`/api/v1/projects/${encodeURIComponent(projectId)}/members/${encodeURIComponent(userId)}`, {
      method: 'DELETE',
      headers: { 'Idempotency-Key': idempotencyKey || generateIdempotencyKey() },
    });
  },

  async getBoardAccess(boardId: string): Promise<{ data: { grants: Array<{ userId: string }>; accessRevision: string | number; nextCursor: string | null } }> {
    const path = `/api/v1/boards/${encodeURIComponent(boardId)}/access`;
    type Page = {grants: {userId: string}[]; accessRevision: string; nextCursor: string | null};
    const data = await allBoardGrants(async after => {
      const url = after ? `${path}?after=${encodeURIComponent(after)}` : path;
      return (await request<{data:Page}>(url)).data;
    });
    return { data };
  },

  async setBoardGrant(boardId: string, userId: string, allow: boolean, expectedAccessRevision: string | number): Promise<boolean> {
    const result = await request<{data:{changed:boolean}}>(`/api/v1/boards/${encodeURIComponent(boardId)}/grants/${encodeURIComponent(userId)}`, {
      method: allow ? 'PUT' : 'DELETE',
      body: JSON.stringify({ expectedAccessRevision: String(expectedAccessRevision) }),
    });
    return result.data.changed;
  },

  async listProjectMembers(projectId: string): Promise<ProjectDirectoryResponse> {
    return request<ProjectDirectoryResponse>(`/api/v1/projects/${encodeURIComponent(projectId)}/members`);
  },

  /** Mentions need cardId (or boardId): the server answers an empty list without one, because mentions are limited to people who can read that board. */
  async listProjectPeople(projectId: string, purpose?: 'display' | 'assignee' | 'mention', opts: { cardId?: string; boardId?: string } = {}): Promise<ProjectPeopleResponse> {
    const q = new URLSearchParams();
    if (purpose) q.set('purpose', purpose);
    if (opts.cardId) q.set('cardId', opts.cardId);
    if (opts.boardId) q.set('boardId', opts.boardId);
    q.set('limit', '100');
    return allPeople(cursor => {
      if (cursor) q.set('cursor', cursor);
      return request<ProjectPeopleResponse>(`/api/v1/projects/${encodeURIComponent(projectId)}/people?${q}`);
    });
  },

  // Boards
  async listBoardCards(boardId: string, query: BoardCardsQuery, signal?: AbortSignal): Promise<CardListResponse> {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) if (value !== undefined) params.set(key, String(value));
    return request(`/api/v1/boards/${encodeURIComponent(boardId)}/cards?${params}`, { signal });
  },

  /** Active cards in one project whose title or description contains the text, on the boards this person can open. */
  async searchProjectCards(projectId: string, query: string, limit: number, signal?: AbortSignal): Promise<CardListResponse & { matchingCardCount?: number }> {
    const params = new URLSearchParams({ query, limit: String(limit) });
    return request(`/api/v1/projects/${encodeURIComponent(projectId)}/cards/search?${params}`, { signal });
  },

  async getCardPlacement(boardId: string, columnId: string, input: PlacementInput): Promise<PlacementResponse> {
    const params = new URLSearchParams({ movingCardId: input.movingCardId, at: input.at });
    if (input.anchorCardId) params.set('anchorCardId', input.anchorCardId);
    return request(`/api/v1/boards/${encodeURIComponent(boardId)}/columns/${encodeURIComponent(columnId)}/placement?${params}`);
  },

  async changeBoardLifecycle(boardId: string, archived: boolean, expectedVersion: number, idempotencyKey: string): Promise<BoardResponse> {
    return request(`/api/v1/boards/${encodeURIComponent(boardId)}/${archived ? 'archive' : 'reopen'}`, {
      method: 'POST', headers: { 'Idempotency-Key': idempotencyKey }, body: JSON.stringify({ expectedVersion }),
    });
  },

  async listProjectBoards(projectId: string, options: { includeArchived?: boolean } = {}): Promise<BoardListResponse> {
    return request<BoardListResponse>(`/api/v1/projects/${encodeURIComponent(projectId)}/boards${options.includeArchived ? '?includeArchived=true' : ''}`);
  },

  async getBoardMetadata(boardId: string, signal?: AbortSignal): Promise<{ data: { id: string; name: string; structureVersion: number; columns: Array<{ id: string; name: string; category: string; position: number }> } }> {
    return request(`/api/v1/boards/${encodeURIComponent(boardId)}/metadata`, { signal });
  },

  async getBoardSnapshot(boardId: string, query?: BoardSnapshotQuery, signal?: AbortSignal): Promise<BoardSnapshotResponse> {
    const params = new URLSearchParams();
    if (query?.titleQuery) params.set('titleQuery', query.titleQuery);
    if (query?.priority) params.set('priority', query.priority);
    if (query?.assigneeId) params.set('assigneeId', query.assigneeId);
    if (query?.due) params.set('due', query.due);
    if (query?.cardLimitPerColumn) params.set('cardLimitPerColumn', String(query.cardLimitPerColumn));

    const queryString = params.toString() ? `?${params.toString()}` : '';
    return request<BoardSnapshotResponse>(`/api/v1/boards/${encodeURIComponent(boardId)}${queryString}`, { signal });
  },

  // Cards
  async createCard(boardId: string, input: CreateCardInput, idempotencyKey?: string): Promise<MutationResponse> {
    const result = await request<MutationResponse>(`/api/v1/boards/${encodeURIComponent(boardId)}/cards`, {
      method: 'POST',
      headers: {
        'Idempotency-Key': idempotencyKey || generateIdempotencyKey(),
      },
      body: JSON.stringify(input),
    });
    practiceAction({ type: 'card', boardId, cardId: result.data.id, fields: input });
    return result;
  },

  async getCard(cardId: string, signal?:AbortSignal): Promise<CardResponse> {
    return request<CardResponse>(`/api/v1/cards/${encodeURIComponent(cardId)}`,{signal});
  },

  async updateCard(cardId: string, input: UpdateCardInput, idempotencyKey?: string): Promise<CardUpdateResponse> {
    const result = await request<CardUpdateResponse>(`/api/v1/cards/${encodeURIComponent(cardId)}`, {
      method: 'PATCH',
      headers: {
        'Idempotency-Key': idempotencyKey || generateIdempotencyKey(),
      },
      body: JSON.stringify(input),
    });
    practiceAction({ type: 'update', cardId, fields: input });
    return result;
  },

  async undoCardMove(cardId:string,input:{expectedVersion:number;expectedBoardVersion:number},idempotencyKey:string):Promise<Omit<MutationResponse, 'data'> & { data: MutationResponse['data'] & { columnId?: string } }> {
    return request(`/api/v1/cards/${encodeURIComponent(cardId)}/move-undo`,{method:'POST',headers:{'Idempotency-Key':idempotencyKey},body:JSON.stringify(input)});
  },
  async moveCard(cardId: string, input: MoveCardInput, idempotencyKey?: string): Promise<MutationResponse> {
    const result = await request<MutationResponse>(`/api/v1/cards/${encodeURIComponent(cardId)}/move`, {
      method: 'POST',
      headers: {
        'Idempotency-Key': idempotencyKey || generateIdempotencyKey(),
      },
      body: JSON.stringify(input),
    });
    practiceAction({ type: 'move', cardId, columnId: input.toColumnId });
    return result;
  },

  async softDeleteCard(cardId: string, input: SoftDeleteCardInput, idempotencyKey?: string): Promise<MutationResponse> {
    return request<MutationResponse>(`/api/v1/cards/${encodeURIComponent(cardId)}/delete`, {
      method: 'POST',
      headers: {
        'Idempotency-Key': idempotencyKey || generateIdempotencyKey(),
      },
      body: JSON.stringify(input),
    });
  },

  // Comments
  async listCardComments(cardId: string, options: { cursor?: string; limit?: number; signal?: AbortSignal } = {}): Promise<CommentListResponse> {
    const query = new URLSearchParams({ limit: String(options.limit ?? 50) });
    if (options.cursor) query.set('cursor', options.cursor);
    return request<CommentListResponse>(`/api/v1/cards/${encodeURIComponent(cardId)}/comments?${query}`, { signal: options.signal });
  },

  async postCardComment(cardId: string, input: PostCommentInput, idempotencyKey?: string): Promise<CommentResponse> {
    return request<CommentResponse>(`/api/v1/cards/${encodeURIComponent(cardId)}/comments`, {
      method: 'POST',
      headers: {
        'Idempotency-Key': idempotencyKey || generateIdempotencyKey(),
      },
      body: JSON.stringify(input),
    });
  },

  async editComment(commentId: string, input: EditCommentInput, idempotencyKey: string): Promise<CommentResponse> {
    return request<CommentResponse>(`/api/v1/comments/${encodeURIComponent(commentId)}`, {
      method: 'PATCH', headers: { 'Idempotency-Key': idempotencyKey }, body: JSON.stringify(input),
    });
  },

  async deleteComment(commentId: string, input: DeleteCommentInput, idempotencyKey: string): Promise<{ data: { success: boolean; id: string; version: number } }> {
    return request(`/api/v1/comments/${encodeURIComponent(commentId)}`, {
      method: 'DELETE', headers: { 'Idempotency-Key': idempotencyKey }, body: JSON.stringify(input),
    });
  },

  // Activity & Notifications
  async listProjectActivity(projectId: string, limit = 50, cursor?: string, signal?: AbortSignal, filters:Omit<ActivityFeedQuery,'projectId'|'limit'|'cursor'>={}): Promise<ActivityListResponse> {
    const query = new URLSearchParams({limit:String(limit)});
    for(const [key,value]of Object.entries(filters))if(value)query.set(key,value);
    if(cursor) query.set('cursor',cursor);
    return request<ActivityListResponse>(`/api/v1/projects/${encodeURIComponent(projectId)}/activity?${query}`,{signal});
  },

  async listWorkspaceActivity(workspaceId:string,options:Partial<ActivityFeedQuery>&{signal?:AbortSignal}={}):Promise<ActivityListResponse>{
    const query=new URLSearchParams({limit:String(options.limit??50)});for(const field of ['projectId','cardId','actorId','action','fromDate','toDate','cursor']as const)if(options[field])query.set(field,options[field]!);
    return request(`/api/v1/workspaces/${encodeURIComponent(workspaceId)}/activity?${query}`,{signal:options.signal});
  },
  async getGithub(projectId: string): Promise<GithubIntegration> {
    return (await request<{ data: GithubIntegration }>(`/api/v1/projects/${encodeURIComponent(projectId)}/github`, { cache: 'no-store' })).data;
  },
  async connectGithub(projectId: string, input: ConnectGithubInput): Promise<GithubSecretResponse['data']> {
    return (await request<GithubSecretResponse>(`/api/v1/projects/${encodeURIComponent(projectId)}/github`, { method: 'POST', body: JSON.stringify(input) })).data;
  },
  async newGithubSecret(projectId: string, connectionId: string, expectedVersion: number): Promise<GithubSecretResponse['data']> {
    return (await request<GithubSecretResponse>(`/api/v1/projects/${encodeURIComponent(projectId)}/github/${encodeURIComponent(connectionId)}/secret`, { method: 'POST', body: JSON.stringify({ expectedVersion }) })).data;
  },
  async disconnectGithub(projectId: string, connectionId: string): Promise<void> {
    await request(`/api/v1/projects/${encodeURIComponent(projectId)}/github/${encodeURIComponent(connectionId)}`, { method: 'DELETE' });
  },
  async prMoves(boardId:string, input?: Pick<NonNullable<import('@flowboard/contracts').PrMovesResponse['data']>, 'opened'|'merged'|'revision'>) {
    return request<import('@flowboard/contracts').PrMovesResponse>(`/api/v1/boards/${encodeURIComponent(boardId)}/pr-moves`,
      input ? { method:'PUT', body:JSON.stringify({ opened:input.opened, merged:input.merged, revision:input.revision }) } : {});
  },
  async listCardPullRequests(cardId: string, signal?: AbortSignal): Promise<import('@flowboard/contracts').PrList> {
    return request<{ data: CardPullRequest[]; connected?: boolean }>(`/api/v1/cards/${encodeURIComponent(cardId)}/pull-requests`, signal ? { signal } : {});
  },
  async listCardActivity(cardId: string, limit = 50, cursor?: string, signal?: AbortSignal): Promise<ActivityListResponse> {
    const query = new URLSearchParams({ limit: String(limit) });
    if (cursor) query.set('cursor', cursor);
    return request<ActivityListResponse>(`/api/v1/cards/${encodeURIComponent(cardId)}/activity?${query}`, { signal });
  },

  async listMyTasks(projectId: string | null, options: Partial<Pick<MyTasksQuery,'due'|'priority'|'cursor'|'limit'>> & {signal?:AbortSignal; timezone?:string} = {}): Promise<{ data: Array<CardSummary & { projectName?: string; boardName?: string; columnTitle?: string }>; nextCursor:string|null; asOfDate:string; timezone:string }> {
    const query = new URLSearchParams({limit:String(options.limit??50)});
    if (projectId) query.set('projectId',projectId);
    if (options.timezone) {
      query.set('scope','work');
      query.set('timezone',options.timezone);
    }
    for(const field of ['due','priority','cursor'] as const) if(options[field]) query.set(field,options[field]!);
    return request(`/api/v1/me/tasks?${query}`,{signal:options.signal});
  },

  async listNotifications(options:{cursor?:string;limit?:number;signal?:AbortSignal} = {}): Promise<NotificationListResponse> {
    const query = new URLSearchParams({limit:String(options.limit??50)});
    if(options.cursor) query.set('cursor',options.cursor);
    return request<NotificationListResponse>(`/api/v1/notifications?${query}`,{signal:options.signal});
  },

  async markNotificationRead(id: string): Promise<void> {
    await request<unknown>(`/api/v1/notifications/${encodeURIComponent(id)}/read`, { method: 'PATCH' });
  },

  async markAllNotificationsRead(): Promise<void> {
    await request<unknown>('/api/v1/notifications/mark-all-read', { method: 'POST' });
  },

  // Trash
  async restoreCard(cardId: string, input: RestoreCardInput, idempotencyKey?: string): Promise<MutationResponse> {
    return request<MutationResponse>(`/api/v1/cards/${encodeURIComponent(cardId)}/restore`, {
      method: 'POST',
      headers: { 'Idempotency-Key': idempotencyKey || generateIdempotencyKey() },
      body: JSON.stringify(input),
    });
  },

  async listProjectTrash(projectId: string, options:{cursor?:string;limit?:number;signal?:AbortSignal} = {}): Promise<TrashListResponse> {
    const query = new URLSearchParams({limit:String(options.limit??50)});
    if(options.cursor) query.set('cursor',options.cursor);
    return request<TrashListResponse>(`/api/v1/projects/${encodeURIComponent(projectId)}/trash?${query}`,{signal:options.signal});
  },
};
