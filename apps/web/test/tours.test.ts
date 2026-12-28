import { GUIDE_IDS } from '@flowboard/contracts';
import { continuation, guideHidden, preparationState, waitingForBoard, hasUsableBoard, restoreGuideFocus, retireStep, setupTarget } from '../src/lib/guide-state.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { tours, type TourStep } from '../src/lib/tours.ts';
import { guideAction, allowedStep, chooseGuide, placeGuide, remember, remembered } from '../src/lib/guide-state.ts';

test('only the server-selected unseen guide is offered, including before migration', () => {
  const data = { available:false, eligible:'welcome', seen:[] } as const;
  assert.equal(chooseGuide('a', {...data, seen:[]}), 'welcome');
  remember('a', 'welcome', 'dismissed');
  assert.equal(chooseGuide('a', {...data, seen:[]}), null);
  assert.equal(remembered('b','welcome'), undefined);
  assert.equal(chooseGuide('b', {available:true, eligible:'plan-and-link', seen:['welcome']}), 'plan-and-link');
  assert.equal(chooseGuide('b', {available:true, eligible:'plan-and-link', seen:['plan-and-link']}), null);
});

test('local fallback survives a new tab and isolates users', () => {
  const values = new Map();
  Object.defineProperty(globalThis, 'localStorage', {configurable:true, value:{
    getItem: (name:string) => values.get(name), setItem: (name:string,value:string) => values.set(name,value),
  }});
  try {
    remember('c','welcome','skipped');
    assert.equal(values.get('flowboard.guide.c:welcome'), 'skipped');
    values.set('flowboard.guide.d:welcome','completed');
    assert.equal(remembered('d','welcome'),'completed');
  } finally { Reflect.deleteProperty(globalThis,'localStorage'); }
});

test('readers skip changes and members skip management', () => {
  const targets = (edit:boolean, manage:boolean) => Object.values(tours).flat()
    .filter(step => allowedStep(step as TourStep,edit,manage)).map(step => step.target);
  assert.ok(!targets(false,false).includes('move'));
  assert.ok(targets(true,false).includes('move'));
  const duplicate = tours['card-workflow'].find(step => step.title === 'Spot repeated work') as TourStep;
  assert.ok(!allowedStep(duplicate,true,false));
  assert.ok(allowedStep(duplicate,true,true));
  // Import and Trash have no rule here: the sidebar only shows those links to people who may use them.
  assert.match(readFileSync(new URL('../src/components/shell/rail.tsx', import.meta.url),'utf8'), /access\.manage\.map\(\(item\) => <NavLink tour=\{item\}/);
});

test('skip if there is no room beside the highlighted control', () => {
  const box = {width:296,height:180};
  const target = {left:0,right:320,top:50,bottom:90};
  assert.deepEqual(placeGuide(320,640,box,target),{left:12,top:104});
  assert.equal(placeGuide(320,240,box,target),null);
});

test('each release has a tour and every short step points at a real source attribute', () => {
  const root = new URL('../src/', import.meta.url);
  const source = readdirSync(root,{recursive:true,encoding:'utf8'}).filter(path => path.endsWith('.tsx'))
    .map(path => readFileSync(new URL(path,root),'utf8')).join('\n');
  assert.deepEqual(Object.keys(tours).sort(), [...GUIDE_IDS].sort());
  const rail = readFileSync(new URL('components/shell/rail.tsx', root), 'utf8');
  const manage = rail.match(/const MANAGE:[^=]+= \{([^]*?)\n\};/)?.[1] ?? '';
  const keys = Array.from(manage.matchAll(/(\w+):\s*\{\s*label:/g), match => match[1]);
  const notes = readFileSync(new URL('components/settings/release-notes-panel.tsx',root),'utf8');
  assert.deepEqual(Object.keys(tours).slice(1).sort(), Array.from(notes.matchAll(/^    id: '([^']+)'/gm), m => m[1]).filter(id => id !== 'sidebar-and-walkthrough').sort());
  for (const steps of Object.values(tours)) {
    for (const step of steps as readonly TourStep[]) {
      for (const name of [step.target, step.fallback].filter(Boolean)) {
        assert.ok(source.includes(`data-tour="${name}"`) || source.includes(`tour="${name}"`) ||
          (rail.includes('access.manage.map((item) => <NavLink tour={item}') && keys.includes(name!)), name);
      }
      assert.ok(step.title.length <= 35,step.title);
      assert.ok(step.body.length <= 150 && (step.fallbackBody?.length ?? 0) <= 150,step.body);
    }
  }
});

test('starting an offer with no resolved targets cannot complete the tour', () => {
  assert.equal(guideAction(-1, 0), 'Start');
  assert.equal(guideAction(0, 1), 'Finish');
  assert.equal(guideAction(0, 2), 'Next');
  assert.equal(guideAction(1, 2), 'Finish');
});

test('retiring a shared phone control preserves subsequent instructions and terminates', () => {
  const menu = {};
  const steps = [menu, {}, menu, menu];
  const { remaining: next, outcome } = retireStep(steps, 2);
  assert.equal(outcome, null);
  assert.deepEqual(next, steps.slice(0, 3));
  assert.equal(guideAction(2, next.length), 'Finish');
  assert.deepEqual(retireStep([menu], 0), { remaining: [], outcome: 'skipped' });
  assert.deepEqual(retireStep(['setup', menu], 1), { remaining: ['setup'], outcome: 'skipped' });
  assert.deepEqual(tours.welcome.filter(step => setupTarget('welcome', step.target,false,false)).map(step => step.target),
    ['create-project','search','inbox']);
});

test('storage denied by the browser still remembers a dismissal in memory', () => {
  Object.defineProperty(globalThis, 'localStorage', {configurable:true, get() { throw new Error('blocked'); }});
  try {
    remember('private','welcome','dismissed');
    assert.equal(remembered('private','welcome'),'dismissed');
  } finally { Reflect.deleteProperty(globalThis,'localStorage'); }
});

test('welcome continuation waits for loaded boards with a live destination', () => {
  const archived = { isArchived: true };
  const live = { isArchived: false };
  assert.equal(hasUsableBoard(false, [live]), false);
  assert.equal(hasUsableBoard(true, [archived]), false);
  assert.equal(hasUsableBoard(true, [archived, live]), true);
});

test('preparation timeout leaves focus alone after the person moves outside the guide', () => {
  let calls = 0;
  const restore = () => { calls++; };
  const button = {} as Element;
  const panel = { contains: (node: Node | null) => node === button };
  restoreGuideFocus(panel, {} as Element, restore);
  restoreGuideFocus(null, button, restore);
  assert.equal(calls, 0);
  restoreGuideFocus(panel, button, restore);
  assert.equal(calls, 1);
});

test('closing a surface preserves the instruction until setup advances', () => {
  for (const target of ['search', 'inbox']) {
    assert.equal(continuation(target, false, false, 'create-project'), target);
    assert.equal(continuation(target, true, false, 'create-project'), 'create-board');
    assert.equal(continuation(target, true, false, 'create-board'), target);
    assert.equal(continuation(target, true, true, 'create-board'), 'boards');
    assert.equal(continuation(target, true, true, 'create-project'), 'boards');
  }
  assert.equal(continuation(undefined, true, true), undefined);
  assert.equal(continuation('create-project', false, false), 'create-project');
  assert.equal(continuation('create-project', true, false), 'create-board');
  assert.equal(continuation('create-board', true, false), 'create-board');
  assert.equal(continuation('create-board', true, true), 'boards');
  for (const target of ['boards', 'card', 'filter', 'search']) {
    assert.equal(continuation(target, true, true), target);
  }
});

test('release management keeps New board after setup', () => {
  const step = tours['board-management'].find(item => item.target === 'create-board');
  assert.ok(step);
  assert.equal(setupTarget('board-management', step.target, true, true), true);
  assert.equal(setupTarget('welcome', step.target, true, true), false);
});

test('paused setup survives extended navigation and board loading', () => {
  const target = continuation('create-board', true, true);
  for (let tick = 0; tick < 100; tick++) {
    assert.equal(preparationState(true, false, tick), 'continue');
    assert.equal(waitingForBoard(target, tick < 50 ? '/project' : '/board', true, false), true);
  }
  assert.equal(waitingForBoard(target, '/board', true, true), false);
  assert.equal(preparationState(false, true, 100), 'continue');
  assert.equal(preparationState(false, false, 34), 'expired');
  assert.equal(preparationState(false, false, 0), 'search');
});

test('board instructions wait across detours and guides hide on entry routes', () => {
  for (const target of ['boards','new-card','card','move','filter','layout','view']) {
    assert.equal(waitingForBoard(target, '/settings', true, false), true);
  }
  assert.equal(waitingForBoard('inbox', '/settings', true, false), false);
  assert.equal(guideHidden('/'), true);
  assert.equal(guideHidden('/add-card'), true);
  assert.equal(guideHidden('/board'), false);
});
