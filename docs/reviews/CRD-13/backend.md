# CRD-13 backend handoff

Apply migration 0032 before loading the candidate API. Use a signed-in Owner or a Project Manager with a write grant on the board. With the current card version and an idempotency key, submit PATCH /api/v1/cards/{cardId} with `{"expectedVersion":1,"duplicateOfCardId":"crd_original"}`. A successful response includes the card and its live original reference. Read the card on its original URL, or find it through GET /api/v1/boards/{boardId}/cards?duplicates=only. Use the latest card version and `"duplicateOfCardId":null` to reopen.

The write returns 403 to Members or Viewers, 404 for an inaccessible source board and 409 for a stale version or archived context. The original must be a distinct active canonical card on the same board. A trashed or purged original contributes no display title. Retry the same operation with the same key and body after an uncertain response. Original board content is reauthorized and re-read at replay time.

The local acceptance commands and exact candidate are recorded in the independent review. GitHub CI and hosted environment acceptance are pending.
