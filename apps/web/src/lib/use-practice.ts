'use client';

import { useEffect, useRef, useState } from 'react';
import { usePathname, useSearchParams } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from './guarded-router';
import { useSession } from './session';
import { api } from './api';
import { remember } from './guide-state';
import { advance, beginPractice, inactive, resumePractice, recordPractice, type Practice, type PracticeAction } from './practice-state';

export function usePractice(actor: string) {
  const { state } = useSession();
  const session = state.status === 'ready' ? state.session : null;
  const router = useRouter();
  const client = useQueryClient();
  const path = usePathname();
  const params = useSearchParams();
  const storageKey = 'flowboard.practice.v1.' + encodeURIComponent(actor);
  const [run, setRun] = useState(inactive);
  const current = useRef(inactive);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const deletion = useRef<{ id: string; name: string; key: string } | null>(null);
  const sample = session?.accessibleProjects.find(p => p.id === run.projectId && p.isSample && p.role === 'owner');

  function save(next: Practice) {
    if (current.current === next) return;
    current.current = next;
    setRun(next);
    setError('');
    try {
      if (next.step) localStorage.setItem(storageKey, JSON.stringify(next));
      else localStorage.removeItem(storageKey);
    } catch { /* Keep progress in this tab. */ }
  }

  useEffect(() => {
    if (!session) return;
    let saved: string | null = null;
    try { saved = localStorage.getItem(storageKey); } catch { /* This run will stay in memory. */ }
    save(resumePractice(saved, session));
    const onAction = (event: Event) => {
      if (current.current.step) save(recordPractice(current.current, (event as CustomEvent<PracticeAction>).detail));
    };
    window.addEventListener('flowboard:practice', onAction);
    return () => window.removeEventListener('flowboard:practice', onAction);
  }, [storageKey]); // A session refresh must preserve in-flight practice progress.

  useEffect(() => {
    const { step, projectId, boardId, readOnly } = run;
    const inProject = !projectId || readOnly || params.get('project') === projectId;
    if ((step === 'inbox' && path === '/inbox') ||
        (step === 'tasks' && path === '/my-tasks' && inProject) ||
        (step === 'activity' && path === '/activity' && inProject) ||
        (step === 'calendar' && path === '/board' && params.get('view') === 'calendar' && (readOnly || params.get('id') === boardId))) {
      save(advance(run));
    }
  }, [path, params, run]);

  function start() {
    if (!session || busy || current.current.step) return;
    save(beginPractice(session));
  }

  function end() {
    const outcome = current.current.step === 'finish' ? 'completed' : 'dismissed';
    remember(actor, 'welcome', outcome);
    void api.saveGuide('welcome', outcome).catch(() => {});
    save(inactive);
  }

  function skip() {
    if (current.current.step === 'finish') end();
    else save(advance(current.current));
  }

  async function remove() {
    if (!sample || run.step !== 'finish' || run.readOnly || busy) return;
    setBusy(true);
    setError('');
    try {
      // Reuse the same key if an answer was lost. The server also checks ownership,
      // the immutable sample flag and the exact name in the deletion transaction.
      if (deletion.current?.id !== sample.id || deletion.current.name !== sample.name) {
        deletion.current = { id: sample.id, name: sample.name, key: crypto.randomUUID() };
      }
      await api.deleteSample(sample.id, sample.name, deletion.current.key);
      end();
      await client.invalidateQueries({ queryKey: ['session'] });
      router.replace('/projects');
    } catch {
      setError('We couldn’t confirm deletion. Refresh your projects or try again.');
    } finally {
      setBusy(false);
    }
  }

  return {
    ...run, busy, error, sampleName: sample?.name ?? '', start, end, skip, keep: end, remove,
    create: () => window.dispatchEvent(new Event('flowboard:create-sample')),
  };
}
