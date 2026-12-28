import test from 'node:test';
import assert from 'node:assert/strict';
import { api } from '../src/lib/api.ts';
import { workGroups } from '../src/lib/work-groups.ts';

test('My work uses the supplied local date and groups through Sunday across New Year', () => {
  const cards = ['2026-12-30','2026-12-31','2027-01-01','2027-01-03','2027-01-04',null]
    .map(dueDate => ({dueDate}));
  assert.deepEqual(workGroups(cards,'2026-12-31').map(g=>[g.label,g.cards.length]),
    [['Overdue',1],['Today',1],['This week',2],['Later',1],['No date',1]]);
  assert.deepEqual(workGroups(cards.slice(3,5),'2027-01-03').map(g=>g.label),['Today','Later']);
});

test('My work makes a single personal request per page, including when filtered', async t => {
  const calls: URL[] = [];
  t.mock.method(globalThis,'fetch',async (url:string)=>{
    calls.push(new URL(url,'http://local'));
    return Response.json({data:[],nextCursor:null,asOfDate:'2026-12-31',timezone:'Asia/Kolkata'});
  });
  await api.listMyTasks(null,{timezone:'Asia/Kolkata'});
  assert.equal(calls.length,1);
  assert.deepEqual(Object.fromEntries(calls[0]!.searchParams),{scope:'work',timezone:'Asia/Kolkata',limit:'50'});
  await api.listMyTasks('project 2',{timezone:'Asia/Kolkata',cursor:'more+/'});
  assert.equal(calls.length,2);
  assert.deepEqual(Object.fromEntries(calls[1]!.searchParams),{
    projectId:'project 2',scope:'work',timezone:'Asia/Kolkata',limit:'50',cursor:'more+/',
  });
});

test('a stale My work cursor clears protected rows under every filter and reloads page one', async () => {
  const { QueryClient, InfiniteQueryObserver } = await import('@tanstack/react-query');
  const { isStaleWorkPage, resetWorkPages } = await import('../src/lib/work-pages.ts');
  const { ApiError } = await import('../src/lib/api.ts');
  const client = new QueryClient({defaultOptions:{queries:{retry:false,gcTime:0}}});
  const key=['my-tasks',null,'actor'];
  const filtered=['my-tasks','restricted','actor'];
  const pages={pages:[{data:[{id:'revoked'}],nextCursor:'old'}],pageParams:[null]};
  client.setQueryData(key,pages);
  client.setQueryData(filtered,pages);
  const seen: Array<string|null>=[];
  const observer=new InfiniteQueryObserver(client,{
    queryKey:key,initialPageParam:null as string|null,staleTime:Infinity,
    queryFn:async ({pageParam})=>{
      seen.push(pageParam);
      if(pageParam) throw new ApiError(409,'STALE_CURSOR','Access changed');
      return {data:[{id:'allowed'}],nextCursor:null as string|null};
    },
    getNextPageParam:last=>last.nextCursor??undefined,
  });
  const stop=observer.subscribe(()=>{});
  try {
    const result=await observer.fetchNextPage();
    assert.ok(isStaleWorkPage(result.error));
    const reset=resetWorkPages(client);
    assert.equal(client.getQueryData(filtered),undefined);
    await reset;
    assert.deepEqual(seen,['old',null]);
    assert.deepEqual(observer.getCurrentResult().data?.pages[0]?.data,[{id:'allowed'}]);
  } finally { stop(); observer.destroy(); client.clear(); }
});

test('refused My work clears other filter caches without refetching the active refused query', async () => {
  const { QueryClient } = await import('@tanstack/react-query');
  const { clearOtherWorkPages } = await import('../src/lib/work-pages.ts');
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  const activeKey = ['my-tasks', null, 'actor', { due: undefined, priority: undefined, timezone: 'UTC' }] as const;
  const otherKey = ['my-tasks', 'p2', 'actor', { due: undefined, priority: 'high', timezone: 'UTC' }] as const;
  const unrelatedKey = ['board', 'b1'] as const;
  client.setQueryData(activeKey, { pages: [{ data: [{ id: 'active-row' }], nextCursor: null }], pageParams: [null] });
  client.setQueryData(otherKey, { pages: [{ data: [{ id: 'revoked-row' }], nextCursor: null }], pageParams: [null] });
  client.setQueryData(unrelatedKey, { id: 'b1' });
  try {
    clearOtherWorkPages(client, activeKey);
    assert.equal(client.getQueryData(otherKey), undefined);
    assert.ok(client.getQueryData(activeKey));
    assert.deepEqual(client.getQueryData(unrelatedKey), { id: 'b1' });
  } finally { client.clear(); }
});

test('getBoardMetadata fetches the narrow metadata endpoint instead of a board snapshot', async t => {
  const calls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    calls.push(url);
    return Response.json({ data: { id: 'brd 1', name: 'Board', structureVersion: 1, columns: [] } });
  });
  await api.getBoardMetadata('brd 1');
  assert.deepEqual(calls, ['/api/v1/boards/brd%201/metadata']);
});
