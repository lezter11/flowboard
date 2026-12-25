'use client';

import { BoardSkeleton } from '@/components/board/board-skeleton';
import { Suspense } from 'react';
import { BoardView } from '@/components/board/board-view';

export default function BoardPage() {
  return <Suspense fallback={<BoardSkeleton />}><BoardView /></Suspense>;
}
