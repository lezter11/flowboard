'use client';

import { useIsMutating, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { PinnedBoard } from '@flowboard/contracts';
import { api } from '@/lib/api';
import { usePollKeys } from '@/components/polling';
import { useToast } from '@/components/ui/toasts';
import { toastFailure } from '@/lib/toast-failure';
import { isBoardPinned } from '@/lib/sidebar-items';

export const pinnedBoardsQueryKey = (actorId: string) => ['pinned-boards', actorId] as const;

type PinTarget = Pick<PinnedBoard, 'boardId' | 'boardName'>;

/** Per-user pinned boards synced across devices through foreground polling. */
export function usePinnedBoards(actorId: string) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const enabled = !!actorId;
  const key = pinnedBoardsQueryKey(actorId);
  const query = useQuery({
    queryKey: key,
    queryFn: async ({ signal }) => (await api.listPinnedBoards(signal)).data,
    enabled,
    staleTime: 0,
  });
  usePollKeys([key], enabled);

  // The rail and Board options share a pending state. A failed save must
  // never put an old snapshot of revoked board names back into the cache.
  const busy = useIsMutating({ mutationKey: key }) > 0;
  const change = useMutation({
    mutationKey: key,
    mutationFn: async (command: PinTarget & { pin: boolean }) => {
      if (command.pin) await api.pinBoard(command.boardId);
      else await api.unpinBoard(command.boardId);
    },
    onError: (error, target) => toastFailure(toast, error, { boardName: target.boardName }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: key }),
  });

  const available = query.isSuccess && query.data.available;
  const pins = available ? query.data.boards : [];

  return {
    pins,
    available,
    ready: query.isSuccess,
    isPinned: (boardId: string) => isBoardPinned(pins, boardId),
    busy,
    pin: (target: PinTarget) => change.mutate({ ...target, pin: true }),
    unpin: (boardId: string, boardName: string) => change.mutate({ boardId, boardName, pin: false }),
  };
}
