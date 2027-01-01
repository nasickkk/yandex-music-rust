import test from 'node:test';
import assert from 'node:assert/strict';
import {brandClick,initialClicks} from './brand-trigger.ts';
test('exactly five quick clicks trigger once and enforce cooldown',()=>{
  let state=initialClicks;
  for(let i=0;i<5;i++){
    const result=brandClick(state,100+i*300);state=result.state;
    assert.equal(result.trigger,i===4);
  }
  assert.equal(brandClick(state,1500).trigger,false);
  assert.equal(brandClick(state,7000).state.count,1);
});
test('slow clicks reset the sequence',()=>{
  const first=brandClick(initialClicks,1);
  const later=brandClick(first.state,4100);
  assert.equal(later.state.count,1);
  assert.equal(later.trigger,false);
});
