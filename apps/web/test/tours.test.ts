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
  assert.ok(!targets(true,false).includes('trash'));
  assert.ok(targets(true,true).includes('trash'));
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
  const notes = readFileSync(new URL('components/settings/release-notes-panel.tsx',root),'utf8');
  assert.deepEqual(Object.keys(tours).slice(1).sort(), Array.from(notes.matchAll(/^    id: '([^']+)'/gm), m => m[1]).sort());
  for (const steps of Object.values(tours)) {
    for (const step of steps as readonly TourStep[]) {
      for (const name of [step.target, step.fallback].filter(Boolean)) {
        assert.ok(source.includes(`data-tour="${name}"`) || source.includes(`tour="${name}"`) ||
          (source.includes('tour={item}') && source.includes(`'${name}'`)), name);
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
