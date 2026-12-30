/** Lightweight operation metadata. Schema generation is build-time in scripts/generate-openapi.ts. */
export interface OpenApiResponseDefinition { schema?: string; contentType?: string; description: string; empty?: boolean; }
export interface OpenApiRouteDefinition {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'OPTIONS';
  path: string;
  basePath?: string;
  summary: string;
  description: string;
  minimumRole: 'owner' | 'manager' | 'member' | 'viewer' | 'authenticated';
  requiresIdempotencyKey?: boolean;
}
/** Rich build-time operation bindings extend the original consumer metadata interface. */
export interface OpenApiOperationDefinition extends OpenApiRouteDefinition {
  auth: 'public' | 'optional-session' | 'session' | 'session-or-token' | 'admin-secret' | 'local-test' | 'oauth-mcp' | 'github-signature';
  patScope?: 'projects:read' | 'boards:read' | 'cards:read' | 'cards:create' | 'cards:change';
  requestSchema?: string;
  querySchema?: string;
  requestKind?: 'json' | 'image' | 'xlsx' | 'form';
  requestOptional?: boolean;
  errorKind?: 'oauth' | 'jsonrpc';
  maxRequestBytes?: number;
  replay?: boolean;
  source: string;
  responses: Record<string, OpenApiResponseDefinition>;
  variants?: Record<string, string>;
  lifecycle?: 'retired' | 'local-only' | 'active';
}
export const OPENAPI_SPEC_METADATA = {
  openapi: '3.1.0',
  info: { title: 'Flowboard API', version: '0.3.0',
    description: 'Current mounted Node/Worker HTTP operations. Project membership plus board grants protect board-derived data; ten PAT bearer capabilities are an explicit subset of session authority. Hosted MCP uses separate OAuth-only authority on its exact transport path, with standard unwrapped OAuth and JSON-RPC wire formats.' },
  servers: [{ url: '/', description: 'Current origin; paths include /api/v1 or root health namespace.' }],
} as const;

type Options = Partial<Omit<OpenApiOperationDefinition, 'method'|'path'|'minimumRole'|'summary'|'responses'|'source'>> & {
  status?: number; contentType?: string; source?: string; responses?: Record<string, OpenApiResponseDefinition>;
};
function operation(method: OpenApiRouteDefinition['method'], path: string, minimumRole: OpenApiRouteDefinition['minimumRole'], summary: string,
  responseSchema: string | undefined, options: Options = {}): OpenApiOperationDefinition {
  const { status = 200, contentType, source = 'apps/api/src/http/routes/', responses, ...rest } = options;
  return { method, path, minimumRole, summary, auth: 'session', description: summary, source,
    responses: responses ?? { [status]: { ...(responseSchema ? { schema: responseSchema } : {}), ...(contentType ? { contentType } : {}), description: summary } }, ...rest };
}
const source = (name: string) => `apps/api/src/http/routes/${name}.ts`;
const rows: OpenApiOperationDefinition[] = [];
const add = (...args: Parameters<typeof operation>) => rows.push(operation(...args));
const mutation = (requestSchema?: string, extra: Options = {}): Options => ({ requiresIdempotencyKey: true, replay: true,
  ...(requestSchema ? { requestSchema } : {}), ...extra });

for (const path of ['/health/live','/health/jobs','/api/v1/activity/health','/api/v1/notifications/health']) {
  add('GET', path.startsWith('/api/v1') ? path.slice(7) : path, 'authenticated', 'Liveness without private data', 'Health',
    { auth: 'public', basePath: path.startsWith('/api/v1') ? '/api/v1' : '', source: path.startsWith('/health/') ? 'apps/api/src/http/app.ts' : source(path.includes('activity') ? 'activity' : 'notifications') });
}
add('GET','/health/ready','authenticated','Database readiness probe','Ready',{auth:'public',basePath:'',source:'apps/api/src/http/app.ts'});
add('GET','/live','authenticated','Open a browser WebSocket for private change hints',undefined,{
  source:source('live'), querySchema:'LiveQuery',
  description:'Same-origin session cookie and WebSocket upgrade required. Send ping for pong. On changed, check /changes. On close 4001, refresh access before reconnecting.',
  responses:{101:{description:'WebSocket upgrade',empty:true},426:{description:'WebSocket upgrade required',empty:true}},
});
add('GET','/changes','authenticated','Compare private change tokens for the signed-in browser','ChangeCheckResponse',{source:source('changes'),querySchema:'ChangeCheckQuery'});
add('GET','/session','authenticated','Read signed-in actor, owned containers, authorized project summaries, limits and last location','GetSessionResponse',{source:source('session')});
add('POST','/request-forms','authenticated','Manage a board request link, or submit and list requests with one','RequestFormResponse',{requestSchema:'RequestFormInput',source:source('request-forms')});
add('GET','/session/summary','authenticated','Read daily email preference','SummaryResponse',{source:source('session')});
add('PUT','/session/summary','authenticated','Change daily email preference','SummaryResponse',{requestSchema:'SummaryInput',source:source('session')});
add('GET','/session/unsubscribe','authenticated','Confirm daily summary unsubscribe',undefined,{auth:'public',contentType:'text/html',querySchema:'UnsubscribeQuery',source:source('session')});
add('POST','/session/unsubscribe','authenticated','Stop daily summaries using the emailed key',undefined,{auth:'public',contentType:'text/plain',querySchema:'UnsubscribeQuery',source:source('session')});
add('PATCH','/session/profile','authenticated','Update own display name; avatar/email remain provider-managed','ProfileResponse',{requestSchema:'UpdateProfileInput',source:source('session')});
add('PATCH','/session/name','authenticated','Save and confirm first/last names','SaveNameResponse',{requestSchema:'SaveNameInput',source:source('session')});
add('GET','/me/guides','authenticated','Read own guide eligibility and receipts, including availability during rollout','GuidesResponse',{source:source('guides')});
add('PUT','/me/guides/{guideId}','authenticated','Keep the first outcome for this guide on the signed-in account','GuideReceiptResponse',{requestSchema:'GuideInput',source:source('guides')});
add('GET','/me/pinned-boards','authenticated','Read own pinned boards with current access re-checked on every read; empty and available:false before migration 0037','PinnedBoardsResponse',{source:source('pinned-boards')});
add('PUT','/me/pinned-boards/{boardId}','viewer','Pin an accessible active board for the signed-in person (up to 5 per user)','PinBoardResponse',{source:source('pinned-boards'),description:'Session-only. Checks current board access and project/board active state. Enforces the 5-board limit under a per-user lock with 409 QUOTA_EXCEEDED. Returns 409 PINNED_BOARDS_UNAVAILABLE before migration 0037.'});
add('DELETE','/me/pinned-boards/{boardId}','authenticated','Unpin a board for the signed-in person; idempotent and non-disclosing',undefined,{status:204,source:source('pinned-boards'),description:'Session-only. Removes only the caller’s own pin row without revealing whether a foreign board exists. Returns 409 PINNED_BOARDS_UNAVAILABLE before migration 0037.'});
add('PUT','/session/last-location','authenticated','Remember currently authorized project/board location','LastLocationWireResponse',{requestSchema:'UpdateLastLocationInput',source:source('session')});
add('POST','/session/logout','authenticated','Revoke an optional current cookie session and clear cookie; anonymous/expired sessions also receive204 with no JSON response',undefined,{auth:'optional-session',status:204,source:source('session')});
add('POST','/session/logout-everywhere','authenticated','End every browser session of the signed-in person and clear the cookie; connected apps and access tokens are unchanged',undefined,{status:204,source:source('session')});
add('POST','/session/dev-login','authenticated','Synthetic/local opt-in email login; unavailable on deployed Worker','DevLoginResponse',{auth:'local-test',lifecycle:'local-only',requestSchema:'DevLoginInput',source:source('session')});
for(const path of ['/auth/google','/auth/google/start']) add('GET',path,'authenticated','Begin Google OAuth; optional safe same-app next path',undefined,{auth:'public',querySchema:'GoogleStartQuery',status:302,source:source('google-auth')});
add('POST','/auth/google/link','authenticated','Start explicit Google account linking from a live Flowboard browser session','GoogleLinkStartResponse',{source:source('google-auth'),description:'Requires the browser Origin to match the configured Google callback origin. The returned Google URL starts the matching browser OAuth attempt.'});
add('GET','/auth/google/callback','authenticated','Verify provider/state and issue session; failures redirect to fixed sign-in state',undefined,{auth:'public',querySchema:'GoogleCallbackQuery',status:302,source:source('google-auth')});
add('GET','/workspaces','authenticated','List owned workspaces only','WorkspaceListResponse',{source:source('workspaces')});
add('POST','/workspaces','authenticated','Retired manual workspace creation; personal workspace is ensured internally','WorkspaceCreateRetiredError',{status:410,lifecycle:'retired',source:source('workspaces')});
add('PATCH','/workspaces/{workspaceId}','owner','Update owned workspace name/timezone using expectedVersion','WorkspaceResponse',{requestSchema:'UpdateWorkspaceInput',source:source('workspaces')});
add('POST','/workspaces/{workspaceId}/transfer-ownership','authenticated','Retired beta ownership transfer; no ownership mutation','OwnershipTransferRetiredError',{status:410,lifecycle:'retired',source:source('workspaces')});
add('GET','/projects','authenticated','List only owned or explicitly granted projects, paginated','ProjectListResponse',{querySchema:'ListQuery',auth:'session-or-token',patScope:'projects:read',source:source('projects')});
add('POST','/projects','authenticated','Create owned project in ensured personal workspace; strict body excludes workspaceId','ProjectResponse',mutation('CreateOwnProjectInput',{status:201,source:source('projects')}));
add('GET','/workspaces/{workspaceId}/projects','viewer','List accessible projects inside one workspace','ProjectListResponse',{querySchema:'ListQuery',source:source('projects')});
add('POST','/workspaces/{workspaceId}/projects','owner','Legacy explicit-owned-workspace project creation with current quotas','ProjectResponse',mutation('CreateProjectInput',{status:201,source:source('projects')}));
add('GET','/projects/{projectId}','viewer','Read currently accessible project metadata','ProjectResponse',{source:source('projects')});
add('DELETE','/projects/{projectId}','owner','Permanently delete an owned walkthrough sample after exact project name confirmation','DeleteSampleProjectResponse',mutation('DeleteSampleProjectInput',{source:source('projects')}));
add('PATCH','/projects/{projectId}','manager','Edit project settings; default landing-board change remains Owner-only','ProjectResponse',mutation('UpdateProjectInput',{source:source('projects')}));
add('GET','/projects/{projectId}/overview','viewer','Read counts and activity restricted to accessible boards and role','ProjectOverviewResponse',{source:source('projects')});
add('GET','/projects/{projectId}/people','viewer','Owner/Manager directory or authorized board-scoped assignee/mention picker','ProjectPeopleResponse',{querySchema:'ProjectPeopleQuery',source:source('projects'),description:'Default/display requires Owner/Project Manager, even with a board, query or cursor. Members/Viewers403 without directory data; outsiders/removed404. Explicit assignee/mention purposes return eligible safe identities only inside an authorized board/card context.'});
add('GET','/projects/{projectId}/members','manager','Owner/Project Manager full People directory including authorized project emails','ProjectDirectoryResponse',{source:source('projects'),description:'User-confirmed Owner/Project Manager only. Member/Viewer403 with no directory data; outsider/removed404. Archived project reads remain allowed for current administrators. Board-scoped public identity pickers are separate.'});
add('GET','/projects/{projectId}/access-summary','viewer','Disclose project membership and separate explicit board access with only visible board counts','ProjectAccessSummaryResponse',{source:source('projects')});
add('PATCH','/projects/{projectId}/members/{userId}','manager','Change roles/status with target protection, optimistic version, quotas and archived-context policy','ProjectMemberResponse',mutation('UpdateProjectMemberInput',{source:source('members')}));
add('DELETE','/projects/{projectId}/members/{userId}','manager','Remove permitted project grant; pure authorized removal remains possible while archived','SuccessResponse',mutation(undefined,{source:source('members')}));
for(const action of ['archive','reopen']) add('POST',`/projects/{projectId}/${action}`,'owner',`${action} project; read-only archive does not pause card trash deadlines`,'ProjectResponse',mutation('ProjectLifecycleInput',{source:source('projects')}));
add('POST','/projects/{projectId}/leave','viewer','Leave own grant, including archived project; Owner cannot leave','SuccessResponse',mutation(undefined,{source:source('invitations')}));
add('POST','/projects/{projectId}/invitations','manager','Invite exact project only; Owner may invite Manager, Manager only Member/Viewer; no implicit boards','InvitationResponse',mutation('CreateInvitationInput',{status:201,source:source('invitations')}));
add('GET','/projects/{projectId}/invitations','manager','Bounded signed-cursor history and safe delivery status/retry eligibility','InvitationListResponse',{querySchema:'InvitationListQuery',source:source('invitations')});
add('POST','/invitations/accept','authenticated','Accept matching verified-email token and project grant; no implicit board access','AcceptInvitationResponse',mutation('AcceptInvitationInput',{source:source('invitations')}));
add('POST','/projects/{projectId}/invitations/{invitationId}/resend','manager','Rotate an unexpired pending token under role/seat/rate checks','InvitationResponse',mutation(undefined,{source:source('invitations')}));
add('POST','/projects/{projectId}/invitations/{invitationId}/revoke','manager','Revoke permitted pending invitation','RevokeInvitationResponse',mutation(undefined,{source:source('invitations')}));
add('GET','/projects/{projectId}/boards','viewer','List accessible boards; bearer variant is metadata-only','BoardListResponse',{querySchema:'ProjectBoardsListQuery',auth:'session-or-token',patScope:'boards:read',variants:{session:'BoardListResponse',personalAccessToken:'PatBoardListResponse'},source:source('boards'),description:'Default or includeArchived=false lists active readable boards. includeArchived=true is session-only Owner/Project Manager administration with current project/board grants; Member/Viewer403, PAT403 TOKEN_OPERATION_FORBIDDEN, foreign404. Literal query text true/false only; current response envelopes remain unchanged.'});
add('POST','/projects/{projectId}/boards','manager','Create board/default columns; Manager creator receives this new board grant only','BoardResponse',mutation('CreateBoardInput',{status:201,source:source('boards')}));
add('GET','/boards/{boardId}/metadata','viewer','Read narrow board/column metadata; no descriptions, cards or counts','BoardMetadataResponse',{auth:'session-or-token',patScope:'boards:read',source:source('boards')});
add('GET','/boards/{boardId}','viewer','Read full bounded board snapshot using session only; PAT deliberately forbidden','BoardSnapshotResponse',{querySchema:'BoardSnapshotQuery',source:source('boards')});
add('PATCH','/boards/{boardId}','owner','Owner-only board name/description edit with optimistic version','BoardResponse',mutation('UpdateBoardInput',{source:source('boards')}));
for(const action of ['archive','reopen']) add('POST',`/boards/{boardId}/${action}`,'manager',`${action} board with expected snapshotVersion, without deleting cards`,'BoardLifecycleResponse',mutation('BoardLifecycleInput',{source:source('boards')}));
add('GET','/boards/{boardId}/access','owner','Read paginated grants for one board and current revision','BoardAccessResponse',{querySchema:'BoardAccessQuery',source:source('board-grants')});
for(const method of ['PUT','DELETE'] as const) add(method,'/boards/{boardId}/grants/{userId}','owner',`${method==='PUT'?'Grant':'Revoke'} board access using expectedAccessRevision; no Idempotency-Key receipt`,'BoardGrantResponse',{requestSchema:'BoardGrantInput',source:source('board-grants')});
add('POST','/boards/{boardId}/columns','manager','Add bounded unique column','ColumnResponse',mutation('CreateColumnInput',{status:201,source:source('boards')}));
add('PATCH','/boards/{boardId}/columns/{columnId}','manager','Edit column with expected board version','ColumnResponse',mutation('UpdateColumnInput',{source:source('boards')}));
add('POST','/boards/{boardId}/columns/reorder','manager','Persist complete column order','BoardRevisionResponse',mutation('ReorderColumnsInput',{source:source('boards')}));
add('DELETE','/boards/{boardId}/columns/{columnId}','manager','Retire an empty live column while preserving history; active/restorable cards and final-column guards prevent removal','BoardRevisionResponse',mutation('DeleteColumnInput',{requestOptional:true,querySchema:'DeleteColumnQuery',source:source('boards')}));
add('GET','/boards/{boardId}/columns/{columnId}/placement','member','Get full-order movement neighbors','PlacementResponse',{querySchema:'PlacementInput',source:source('boards')});
add('GET','/boards/{boardId}/cards','viewer','Page active board cards or marked duplicates with a stable filter cursor','CardListResponse',{querySchema:'BoardCardsQuery',source:source('boards')});
add('POST','/boards/{boardId}/cards','member','Create card atomically; credential-bound retry receipt for PAT callers','CardResponse',mutation('CreateCardInput',{status:201,auth:'session-or-token',patScope:'cards:create',source:source('cards')}));
add('GET','/cards/{cardId}','viewer','Read card detail and public referenced people under current project/board access; card links require a browser session','CardDetailResponse',{auth:'session-or-token',patScope:'cards:read',source:source('cards'),variants:{session:'CardDetailResponse',personalAccessToken:'PatCardDetailResponse'}});
add('PATCH','/cards/{cardId}','member','Bearer callers may only set one assignment with userId, assigned and expectedVersion. Sessions may edit fields or resolve duplicates with the required role.','CardPatchResponse',mutation('UpdateCardInput',{auth:'session-or-token',patScope:'cards:change',source:source('cards'),description:'Bearer callers (cards:change) must send MachineAssignmentInput (userId, assigned, expectedVersion) and receive { data: { id, version } } or MinimalReplayResponse on replay. Session callers send UpdateCardInput and receive CardPatchResponse or MinimalReplayResponse on replay.'}));
add('POST','/cards/{cardId}/move','member','Move using canonical neighbors and card/board versions','CardResponse',mutation('MoveCardInput',{auth:'session-or-token',patScope:'cards:change',source:source('cards')}));
add('GET','/cards/{cardId}/approvers','member','List people who can review this card','ApprovalPeopleResponse',{source:source('approval')});
add('POST','/cards/{cardId}/approval','viewer','Editors request approval and the selected person decides','SuccessResponse',{requestSchema:'ApprovalInput',source:source('approval')});
add('POST','/cards/{cardId}/move-undo','member','Undo as new versioned move without overwriting intervening work','CardResponse',mutation('MoveUndoInput',{source:source('cards')}));
add('GET','/projects/{projectId}/cards/search','viewer','Search active authorized cards within one project','CardSearchResponse',{querySchema:'CardsQuery',auth:'session-or-token',patScope:'cards:read',source:source('cards')});
for(const path of ['/me/tasks','/workspaces/{workspaceId}/my-tasks']) add('GET',path,'viewer',path.startsWith('/workspaces/')?'Read own assignments in one required project':'Read own assignments by project or use scope=work and timezone for open cards across readable boards','MyTasksResponse',{...(path === '/me/tasks' ? {auth:'session-or-token' as const, patScope:'cards:read' as const} : {}),querySchema:path.startsWith('/workspaces/')?'WorkspaceMyTasksQuery':'MyTasksQuery',source:source('cards')});
add('GET','/cards/{cardId}/comments','viewer','Read authorized chronological comments with strict bounded paging','CommentListResponse',{querySchema:'CommentsQuery',source:source('comments')});
add('POST','/cards/{cardId}/comments','member','Post comment with validated UTF-16 mention spans','CommentResponse',mutation('PostCommentInput',{auth:'session-or-token',patScope:'cards:change',status:201,source:source('comments'),description:'Session callers may post up to 10,000 characters with optional validated UTF-16 mention spans. Bearer callers (cards:change) are limited to plain-text comments of at most 2,000 characters with no mentions.'}));
add('PATCH','/comments/{commentId}','member','Author-only comment edit; edits do not resend mentions','CommentResponse',mutation('EditCommentInput',{source:source('comments')}));
add('DELETE','/comments/{commentId}','member','Author or Owner/Manager tombstones comment with expectedVersion','CommentDeleteResponse',mutation('DeleteCommentBodyInput',{querySchema:'DeleteCommentQuery',requestOptional:true,description:'Send expectedVersion in JSON or the canonical query value; when both are present they must agree. Unknown fields and malformed query shape are rejected before mutation.',source:source('comments')}));
for(const [path,role] of [['/cards/{cardId}/activity','viewer'],['/projects/{projectId}/activity','manager'],['/workspaces/{workspaceId}/activity','owner']] as const) add('GET',path,role,'Read current authorized activity scope','ActivityListResponse',{querySchema:path.includes('/cards/')?'CardActivityQuery':path.startsWith('/projects/')?'ProjectActivityQuery':'ActivityFeedQuery',source:source('activity')});
add('GET','/notifications','authenticated','Read own reauthorized inbox','NotificationListResponse',{querySchema:'NotificationQuery',source:source('notifications')});
add('PATCH','/notifications/{id}/read','authenticated','Mark visible own notification read; no body/key required','NotificationResponse',{source:source('notifications')});
add('POST','/notifications/mark-all-read','authenticated','Mark currently visible notifications read','MarkAllReadResponse',{source:source('notifications')});
add('POST','/cards/{cardId}/image-uploads','member','Stage bounded private image upload','ImageUploadResponse',mutation('CreateImageUploadInput',{status:201,source:source('images')}));
add('PUT','/image-uploads/{uploadId}/content','member','Upload bounded bytes for staged image digest/size validation','ImageUploadResponse',{requestKind:'image',source:source('images')});
add('POST','/image-uploads/{uploadId}/finalize','member','Validate and finalize staged image','FinalizedImageResponse',mutation(undefined,{source:source('images')}));
add('GET','/image-uploads/{uploadId}','member','Read own authorized image upload state','ImageUploadResponse',{source:source('images')});
add('DELETE','/image-uploads/{uploadId}','member','Cancel staged image and schedule cleanup','ImageUploadResponse',{source:source('images')});
add('GET','/cards/{cardId}/images','viewer','Read nested image gallery items and saved count','ImageGalleryResponse',{source:source('images')});
for(const suffix of ['content','thumbnail']) add('GET',`/images/{imageId}/${suffix}`,'viewer','Authenticated private image delivery; current board access checked',undefined,{contentType:'image/*',source:source('images')});
add('DELETE','/images/{imageId}','member','Uploader or authorized moderator removes image','ImageDeleteResponse',mutation('DeleteImageInput',{source:source('images')}));
add('POST','/cards/{cardId}/delete','manager','Move card to exact24-hour trash','CardResponse',mutation('SoftDeleteCardInput',{source:source('trash')}));
add('POST','/cards/{cardId}/restore','manager','Restore before exact server cutoff; reauthorize destination','CardResponse',mutation('RestoreCardInput',{source:source('trash')}));
add('GET','/projects/{projectId}/trash','manager','Read authorized trash deadlines and restore actions','TrashListResponse',{querySchema:'TrashQuery',source:source('trash')});
for(const path of ['/import/template','/boards/{boardId}/card-import-template','/boards/{boardId}/import-template']) add('GET',path,path.includes('{boardId}')?'viewer':'authenticated','Download versioned blank seven-column XLSX template',undefined,{contentType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',source:source('imports')});
for(const path of ['/boards/{boardId}/imports','/boards/{boardId}/card-imports']) add('POST',path,'manager','Upload bounded literal XLSX preview; description retained; no cards created yet','ImportStatusResponse',{requestKind:'xlsx',querySchema:'ImportUploadQuery',status:201,source:source('imports')});
for(const prefix of ['/imports/{importId}','/card-imports/{importId}']) {
  add('GET',prefix,'manager','Read actor-owned import preview/results with row pagination','ImportStatusResponse',{querySchema:'ImportPreviewQuery',source:source('imports')});
  add('POST',`${prefix}/mappings`,'manager','Revalidate explicit source-status to authorized-column mapping','ImportStatusResponse',{requestSchema:'UpdateImportMappingsInput',source:source('imports')});
  add('POST',`${prefix}/commit`,'manager','Confirm atomic bounded import with digest/version and retry key','ImportStatusResponse',mutation('CommitImportInput',{source:source('imports')}));
  add('DELETE',prefix,'manager','Cancel pre-commit import and remove temporary content','ImportCancelResponse',{source:source('imports')});
  add('GET',`${prefix}/report`,'manager','Download safe UTF-8 CSV outcome report, not JSON',undefined,{contentType:'text/csv',source:source('imports')});
}
add('GET','/boards/{boardId}/pr-moves','manager','Read pull request move settings','PrMovesResponse',{source:source('github')});
add('PUT','/boards/{boardId}/pr-moves','manager','Save pull request move settings','PrMovesResponse',{requestSchema:'PrMovesInput',source:source('github')});
add('GET','/projects/{projectId}/github','manager','Read the GitHub connection of a project; available is false until the server is ready for it','GithubIntegrationResponse',{source:source('github'),description:'Owner/Project Manager only. Never returns the webhook secret. Member/Viewer403, outsider/removed404. Before migration 0033 the answer is available:false, not an error.'});
add('POST','/projects/{projectId}/github','manager','Connect one project to GitHub; the webhook secret is returned once','GithubSecretResponse',{status:201,requestSchema:'ConnectGithubInput',source:source('github'),description:'One active connection per project. A repeat is refused with409 GITHUB_ALREADY_CONNECTED, so no idempotency receipt is kept and the secret is never stored in one. An empty repository list accepts any repository that signs with the secret.'});
add('POST','/projects/{projectId}/github/{connectionId}/secret','manager','Replace the webhook secret; the old one stops working at once and the new one is returned once','GithubSecretResponse',{requestSchema:'RotateGithubSecretInput',source:source('github'),description:'expectedVersion makes a repeated or stale request409 STALE_VERSION instead of replacing the secret twice.'});
add('DELETE','/projects/{projectId}/github/{connectionId}','manager','Disconnect GitHub; repeating it is safe and pull requests already on cards stay','SuccessResponse',{source:source('github'),description:'Also allowed while the project is archived.'});
add('GET','/cards/{cardId}/pull-requests','viewer','List pull requests linked to a readable card, newest first, at most 50','CardPullRequestsResponse',{source:source('github'),description:'Same project membership and board grant as the card. An empty list before migration 0033.'});
add('POST','/webhooks/github/{connectionId}','authenticated','Receive signed GitHub ping and pull_request deliveries','GithubWebhookResponse',{auth:'github-signature',requestSchema:'GithubWebhookInput',maxRequestBytes:1048576,source:source('github'),
  description:'Called by GitHub, never by a browser. The only authority is X-Hub-Signature-256: HMAC-SHA256 of the exact body bytes with the secret of this one project. An unknown address, a wrong secret and a changed body get the same401. Cookies are ignored; bearer credentials are refused.',
  responses:{200:{schema:'GithubWebhookResponse',description:'Verified and handled: pong, processed, duplicate or ignored'},202:{schema:'GithubWebhookResponse',description:'An event or action Flowboard does not use; nothing was read or stored'}}});
add('POST','/tokens','authenticated','Mint own hashed project-limited capability token; session required; raw token returned once','CreatedTokenResponse',{requestSchema:'CreateTokenInput',status:201,source:source('tokens')});
add('GET','/tokens','authenticated','List own token summaries, never raw bearer secrets','TokenListResponse',{source:source('tokens')});
add('DELETE','/tokens/{tokenId}','authenticated','Revoke own token; cannot administer credentials using a PAT','SuccessResponse',{source:source('tokens')});
add('GET','/system/status','authenticated','Administrative migration/binding status; X-Dev-Secret required','SystemStatusResponse',{auth:'admin-secret',source:source('system'),responses:{200:{schema:'SystemStatusResponse',description:'Migration and binding status'},403:{schema:'AdminStatusError',description:'Route-specific administrative denial (no requestId)'}}});
add('POST','/system/migrate','authenticated','Administrative migration runner; explicit admin secret, no user-session authority','SystemMigrateResponse',{auth:'admin-secret',source:source('system')});


// Hosted OAuth/JSON-RPC is a separate credential surface; it grants no REST authority.
for (const path of ['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/api/v1/mcp'])
  add('GET',path,'authenticated','Discover exact hosted MCP resource and issuer','HostedMcpResourceMetadata',{basePath:'',auth:'public',source:'apps/api/src/http/app.ts'});
add('GET','/.well-known/oauth-authorization-server','authenticated','Discover hosted authorization server endpoints and supported public-client grants','HostedOAuthServerMetadata',{basePath:'',auth:'public',source:'apps/api/src/http/app.ts'});
const protocolErrors = {401:{schema:'HostedMcpError',description:'Missing/invalid OAuth bearer; cookie, PAT and query-token fallback are refused'},403:{schema:'HostedMcpError',description:'Invalid public host or declared Origin'},429:{schema:'HostedMcpError',description:'Connection rate exceeded'},503:{schema:'HostedMcpError',description:'Temporary MCP verification or rate-limit failure'},504:{schema:'HostedMcpError',description:'Request deadline exceeded'}};
add('POST','/mcp','authenticated','Send one stateless MCP JSON-RPC request or notification','HostedMcpResponse',{auth:'oauth-mcp',requestSchema:'HostedMcpMessageInput',maxRequestBytes:131072,errorKind:'jsonrpc',source:source('hosted-mcp'),description:'OAuth bearer only; Accept must include application/json and text/event-stream, Content-Type application/json. Fresh stateless SDK server per request, JSON responses, no batch/SSE session. Authentication precedes SDK parsing. Five existing discovery/search/create tools only; current grants and selected project still apply.',responses:{200:{schema:'HostedMcpResponse',description:'JSON-RPC result/error'},202:{description:'Notification accepted without a response body',empty:true},400:{schema:'HostedMcpError',description:'Invalid/batched/deep JSON-RPC'},406:{schema:'HostedMcpError',description:'Required Accept media types missing'},413:{schema:'HostedMcpError',description:'Body exceeds128KiB'},415:{schema:'HostedMcpError',description:'Content-Type must be application/json'},...protocolErrors}});
for (const method of ['GET','DELETE'] as const) add(method,'/mcp','authenticated','Authenticate then reject unsupported persistent transport method','HostedMcpError',{auth:'oauth-mcp',errorKind:'jsonrpc',source:source('hosted-mcp'),responses:{405:{schema:'HostedMcpError',description:'Valid OAuth bearer, but method unsupported; Allow POST, OPTIONS'},...protocolErrors}});
add('OPTIONS','/mcp','authenticated','Validate protocol CORS preflight without cookie authority',undefined,{auth:'public',errorKind:'jsonrpc',source:source('hosted-mcp'),responses:{204:{description:'Allowed preflight; POST, OPTIONS only',empty:true},403:{schema:'HostedMcpError',description:'Origin, host, method or requested headers refused'}}});
const oauthOptions: Options = {auth:'public',errorKind:'oauth',source:source('hosted-oauth')};
add('GET','/mcp/oauth/authorize','authenticated','Validate public client and PKCE, then redirect to browser-bound consent',undefined,{...oauthOptions,querySchema:'HostedOAuthAuthorizeQuery',status:302,description:'Requires exact configured resource, hosted Claude callback and S256. GET cannot approve. Creates a10-minute browser binding and redirects to /connect?request=opaque-id; authorization response after the session decision uses the stored callback with code/state/iss or error.'});
add('POST','/mcp/oauth/register','authenticated','Register a bounded unverified hosted public client','HostedOAuthRegisterResponse',{...oauthOptions,requestSchema:'HostedOAuthRegisterInput',maxRequestBytes:16384,status:201});
add('POST','/mcp/oauth/token','authenticated','Exchange code plus verifier or rotate refresh credential','HostedOAuthTokenResponse',{...oauthOptions,requestKind:'form',requestSchema:'HostedOAuthTokenInput',maxRequestBytes:16384});
add('POST','/mcp/oauth/revoke','authenticated','Revoke own client-bound connection without disclosing token existence',undefined,{...oauthOptions,requestKind:'form',requestSchema:'HostedOAuthRevokeInput',maxRequestBytes:16384,responses:{200:{description:'Empty success, including unknown token',empty:true}}});
const consentOptions: Options = {auth:'session',errorKind:'oauth',source:source('hosted-oauth')};
add('GET','/mcp/authorization-requests/{requestId}','authenticated','Read safe browser-bound pending consent and paginated eligible projects','HostedMcpAuthorizationView',{...consentOptions,querySchema:'HostedMcpAuthorizationQuery'});
add('POST','/mcp/authorization-requests/{requestId}/decision','authenticated','Approve explicit projects or deny the browser-bound request','HostedMcpDecisionResponse',{...consentOptions,requestSchema:'HostedMcpDecisionInput',maxRequestBytes:16384,description:'Session plus exact Origin, one-use CSRF, browser/request/session binding. Approval requires projectIds (1–20 distinct IDs) or legacy projectId; backend selects the stored callback. Returns an API data envelope with redirectUrl for top-level navigation; never access/code/verifier fields.'});
add('GET','/mcp/connections','authenticated','List safe own continuing connections without credential values','HostedMcpConnectionsResponse',consentOptions);
add('PUT','/mcp/connections/{connectionId}/projects','authenticated','Replace the projects of your connection without changing scopes',undefined,{...consentOptions,requestSchema:'HostedMcpProjectsInput',maxRequestBytes:16384,status:204});
add('DELETE','/mcp/connections/{connectionId}','authenticated','Disconnect own connection idempotently; exact Origin and session required',undefined,{...consentOptions,status:204});

export const OPENAPI_ROUTES: OpenApiOperationDefinition[] = rows;
