import test from 'node:test';
import assert from 'node:assert/strict';
import { validTicket, sameTicket, validStart, allowedHostMessage, stateEvent } from './bridge.mjs';

test('only validated eligible video IDs and tickets can start',()=>{
  const ticket={generation:1,attempt:7};
  assert.equal(validStart({type:'start',ticket,videoId:'abcdefghijk',eligible:true}),true);
  assert.equal(validStart({type:'start',ticket,videoId:'https://example.org',eligible:true}),false);
  assert.equal(validStart({type:'start',ticket,videoId:'abcdefghijk',eligible:false}),false);
  assert.equal(validTicket({generation:1,attempt:Infinity}),false);
  assert.equal(sameTicket(ticket,{generation:2,attempt:7}),false);
});
test('rejects mismatched message origin and source',()=>{
  const parent={};
  assert.equal(allowedHostMessage({source:parent,origin:'https://tauri.localhost'},parent,'https://tauri.localhost'),true);
  assert.equal(allowedHostMessage({source:{},origin:'https://tauri.localhost'},parent,'https://tauri.localhost'),false);
  assert.equal(allowedHostMessage({source:parent,origin:'https://example.org'},parent,'https://tauri.localhost'),false);
});
test('only terminal and playback state events are mapped',()=>{
  assert.equal(stateEvent(0),'Ended');
  assert.equal(stateEvent(1),'Playing');
  assert.equal(stateEvent(2),'Paused');
  assert.equal(stateEvent(3),null);
  assert.equal(stateEvent(-1),null);
});
