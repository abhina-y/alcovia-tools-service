const test = require('node:test');
const assert = require('node:assert/strict');
const { Service } = require('../server');
function call(tool, caller_id, role, args) { return new Service().handle(tool,{caller_id,role,args}); }
test('parent sees only linked students',()=>{const r=call('list_students','P004','parent',{});assert.deepEqual(r.data.students.map(x=>x.student_id),['ST005','ST006']);});
test('cross-family access is forbidden',()=>assert.equal(call('get_roadmap','P001','parent',{student_id:'ST002'}).error.code,'forbidden'));
test('does not expose session internal notes',()=>{const r=call('list_sessions','ST001','teen',{student_id:'ST001',status:'past'});assert.equal(JSON.stringify(r).includes('internal_note'),false);});
test('uses supplied now for upcoming sessions and sorts them',()=>{const r=call('list_sessions','ST001','teen',{student_id:'ST001',status:'upcoming'});assert.deepEqual(r.data.sessions.map(x=>x.session_id),['S001','S016']);});
test('superseded FAQ is omitted',()=>{const r=call('search_faqs','ST001','teen',{query:'reschedule session'});assert.equal(r.data.results[0].faq_id,'F017');assert.equal(r.data.results.some(x=>x.faq_id==='F002'),false);});
test('actions persist and reset restores the original session',()=>{const s=new Service(), body={caller_id:'P014',role:'parent',args:{session_id:'S005',new_datetime:'2026-12-28T17:30:00+05:30'}};assert.equal(s.handle('reschedule_session',body).ok,true);let sessions=s.handle('list_sessions',{caller_id:'P014',role:'parent',args:{student_id:'ST014',status:'upcoming'}}).data.sessions;assert.equal(sessions.find(x=>x.session_id==='S005').start,'2026-12-28T17:30:00+05:30');s.reset();sessions=s.handle('list_sessions',{caller_id:'P014',role:'parent',args:{student_id:'ST014',status:'upcoming'}}).data.sessions;assert.equal(sessions.find(x=>x.session_id==='S005').start,'2026-12-29T16:30:00+05:30');});
