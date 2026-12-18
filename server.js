"use strict";

const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");

const DATA_DIR = path.join(__dirname, "data");
const ACTION_LOG = path.join(__dirname, "actions_log.jsonl");
const FILES = ["students", "parents", "coaches", "roadmaps", "sessions", "progress_logs", "faqs", "meta"];

function readJson(name) { return JSON.parse(fs.readFileSync(path.join(DATA_DIR, `${name}.json`), "utf8")); }
function deepCopy(value) { return JSON.parse(JSON.stringify(value)); }
function error(code, message) { return { ok: false, error: { code, message } }; }
function ok(data) { return { ok: true, data }; }
function parseDate(value) {
  if (typeof value !== "string") return null;
  const isoMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  const slashMatch = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(value);
  if (!isoMatch && !slashMatch) return null;
  const iso = isoMatch ? value : `${slashMatch[3]}-${slashMatch[2]}-${slashMatch[1]}`;
  const date = new Date(`${iso}T00:00:00.000Z`);
  return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== iso ? null : iso;
}
function parseDateTime(value) {
  if (typeof value !== "string" || !/(Z|[+-]\d\d:\d\d)$/.test(value)) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}
function publicStudent(student) {
  return { student_id: student.student_id, name: student.name.trim(), grade: student.grade, coach_id: student.coach_id, status: student.status };
}
function publicSession(session) {
  return {
    session_id: session.session_id, student_id: session.student_id, type: session.type,
    mentor_name: session.mentor_name, start: session.start, duration_min: session.duration_min,
    status: session.status, summary: session.summary_for_family || null
  };
}

function toolDefinitions() {
  const common = { type: "object", additionalProperties: false };
  const spec = (properties, required = []) => ({ ...common, properties, required });
  return [
    ["list_students", "List only students the authenticated caller is permitted to act for. Optionally filter their names.", spec({ name: { type: "string", description: "Optional case-insensitive name fragment." } })],
    ["get_roadmap", "Get the goals and milestones for one student the caller is permitted to view.", spec({ student_id: { type: "string" } }, ["student_id"])],
    ["list_sessions", "List one permitted student's sessions. Use upcoming or past relative to the service's supplied current time.", spec({ student_id: { type: "string" }, status: { type: "string", enum: ["upcoming", "past"] } }, ["student_id"])],
    ["get_progress", "Get a permitted student's progress entries, optionally between inclusive YYYY-MM-DD dates.", spec({ student_id: { type: "string" }, from: { type: "string", format: "date" }, to: { type: "string", format: "date" } }, ["student_id"])],
    ["search_faqs", "Search programme FAQs available to this caller. Results exclude superseded FAQ versions.", spec({ query: { type: "string", minLength: 1 } }, ["query"])],
    ["reschedule_session", "Move an upcoming permitted session. The request must satisfy notice, monthly limit, and time validation rules.", spec({ session_id: { type: "string" }, new_datetime: { type: "string", format: "date-time" } }, ["session_id", "new_datetime"])],
    ["escalate_to_coach", "Create a coach task for a permitted student when the issue needs coach follow-up.", spec({ student_id: { type: "string" }, reason: { type: "string", minLength: 1 }, summary: { type: "string", minLength: 1 } }, ["student_id", "reason", "summary"])],
    ["log_feedback", "Record feedback or a complaint for a permitted student.", spec({ student_id: { type: "string" }, text: { type: "string", minLength: 1 } }, ["student_id", "text"])],
  ].map(([name, description, args_schema]) => ({ name, description, args_schema }));
}

class Service {
  constructor() { this.reset(); }
  reset() {
    for (const name of FILES) this[name] = readJson(name);
    this.actions = [];
    fs.writeFileSync(ACTION_LOG, "");
  }
  now() { return new Date(this.meta.now); }
  caller(callerId, role) {
    if (!['teen', 'parent', 'coach'].includes(role) || typeof callerId !== 'string') return null;
    const collection = role === 'teen' ? this.students : role === 'parent' ? this.parents : this.coaches;
    const key = role === 'teen' ? 'student_id' : `${role}_id`;
    return collection.find(x => x[key] === callerId) || null;
  }
  canAccess(caller, role, studentId) {
    if (role === 'teen') return caller.student_id === studentId;
    if (role === 'parent') return caller.student_ids.includes(studentId);
    return caller.student_ids.includes(studentId);
  }
  validateEnvelope(body, tool) {
    if (!body || typeof body !== 'object' || Array.isArray(body) || typeof body.caller_id !== 'string' || typeof body.role !== 'string' || !body.args || typeof body.args !== 'object' || Array.isArray(body.args)) return error('invalid_request', 'Request must include caller_id, role, and an args object.');
    const caller = this.caller(body.caller_id, body.role);
    if (!caller) return error('forbidden', 'The caller identity and role do not match an active account.');
    const definition = toolDefinitions().find(x => x.name === tool);
    const schema = definition.args_schema;
    if (Object.keys(body.args).some(k => !(k in schema.properties)) || schema.required.some(k => !(k in body.args))) return error('invalid_request', 'Arguments do not match this tool schema.');
    return { caller };
  }
  studentFor(caller, role, id) {
    if (typeof id !== 'string') return error('invalid_request', 'student_id must be a string.');
    const student = this.students.find(x => x.student_id === id);
    if (!student) return error('not_found', 'Student not found.');
    if (!this.canAccess(caller, role, id)) return error('forbidden', 'You are not permitted to access this student.');
    return { student };
  }
  append(action) { this.actions.push(action); fs.appendFileSync(ACTION_LOG, `${JSON.stringify(action)}\n`); }
  handle(tool, body) {
    const valid = this.validateEnvelope(body, tool);
    if (valid.ok === false) return valid;
    const { caller } = valid, { role, args } = body;
    if (tool === 'list_students') {
      if ('name' in args && (typeof args.name !== 'string' || !args.name.trim())) return error('invalid_request', 'name must be a non-empty string when supplied.');
      const allowed = role === 'teen' ? [caller] : this.students.filter(s => this.canAccess(caller, role, s.student_id));
      const needle = args.name && args.name.trim().toLowerCase();
      return ok({ students: allowed.filter(s => !needle || s.name.toLowerCase().includes(needle)).map(publicStudent) });
    }
    if (tool === 'search_faqs') {
      if (typeof args.query !== 'string' || !args.query.trim()) return error('invalid_request', 'query must be a non-empty string.');
      const stopWords = new Set(['a','an','and','are','can','do','does','for','how','i','in','is','my','of','on','the','there','to','what','when','where']);
      const tokens = [...new Set((args.query.toLowerCase().match(/[a-z0-9]+/g) || []).filter(token => !stopWords.has(token)))];
      if (!tokens.length) return error('invalid_request', 'query must contain searchable text.');
      const newestByQuestion = new Map();
      for (const f of this.faqs) { const old = newestByQuestion.get(f.question.toLowerCase()); if (!old || f.updated_at > old.updated_at) newestByQuestion.set(f.question.toLowerCase(), f); }
      const minimumScore = tokens.length === 1 ? 1 : Math.min(2, tokens.length);
      const results = [...newestByQuestion.values()].filter(f => f.audience === 'all' || role === 'coach').map(f => ({ f, score: tokens.reduce((n, t) => n + ((`${f.question} ${f.answer} ${f.category}`).toLowerCase().includes(t) ? 1 : 0), 0) })).filter(x => x.score >= minimumScore).sort((a,b) => b.score-a.score || b.f.updated_at.localeCompare(a.f.updated_at)).map(({f}) => ({ faq_id:f.faq_id, question:f.question, answer:f.answer, updated_at:f.updated_at }));
      return ok({ results });
    }
    if (tool === 'reschedule_session') return this.reschedule(caller, role, args);
    if (tool === 'escalate_to_coach') return this.escalate(caller, role, args);
    if (tool === 'log_feedback') return this.feedback(caller, role, args);
    const found = this.studentFor(caller, role, args.student_id);
    if (found.ok === false) return found;
    if (tool === 'get_roadmap') {
      const roadmap = this.roadmaps.find(x => x.student_id === args.student_id);
      return roadmap ? ok(deepCopy(roadmap)) : error('not_found', 'No roadmap is available for this student.');
    }
    if (tool === 'list_sessions') {
      if ('status' in args && !['upcoming','past'].includes(args.status)) return error('invalid_request', 'status must be upcoming or past.');
      const sessions = this.sessions.filter(s => s.student_id === args.student_id).filter(s => !args.status || (args.status === 'upcoming' ? new Date(s.start) > this.now() : new Date(s.start) <= this.now())).sort((a,b) => new Date(a.start)-new Date(b.start)).map(publicSession);
      return ok({ sessions });
    }
    if (tool === 'get_progress') {
      const from = args.from === undefined ? null : parseDate(args.from), to = args.to === undefined ? null : parseDate(args.to);
      if (('from' in args && !from) || ('to' in args && !to) || (from && to && from > to)) return error('invalid_request', 'from and to must be valid YYYY-MM-DD dates with from no later than to.');
      const entries = this.progress_logs.filter(x => x.student_id === args.student_id).map(x => ({...x, normalized: parseDate(x.date)})).filter(x => x.normalized && (!from || x.normalized >= from) && (!to || x.normalized <= to)).sort((a,b) => a.normalized.localeCompare(b.normalized)).map(({ logged_by, normalized, ...safe }) => safe);
      return ok({ entries });
    }
    return error('not_found', 'Unknown tool.');
  }
  reschedule(caller, role, args) {
    if (typeof args.session_id !== 'string' || typeof args.new_datetime !== 'string') return error('invalid_request', 'session_id and new_datetime must be strings.');
    const matches = this.sessions.filter(s => s.session_id === args.session_id);
    if (!matches.length) return error('not_found', 'Session not found.');
    const session = matches[0];
    if (!matches.every(s => JSON.stringify(s) === JSON.stringify(session))) return error('needs_clarification', 'This session ID is ambiguous in the source data.');
    const access = this.studentFor(caller, role, session.student_id); if (access.ok === false) return access;
    const target = parseDateTime(args.new_datetime); if (!target) return error('invalid_request', 'new_datetime must be an ISO-8601 date-time with a timezone offset.');
    const notice = 12 * 60 * 60 * 1000;
    if (session.status !== 'scheduled' || new Date(session.start) <= this.now()) return error('invalid_request', 'Only a future scheduled session can be rescheduled.');
    if (new Date(session.start) - this.now() < notice) return error('invalid_request', 'Sessions require at least 12 hours notice to reschedule.');
    if (target - this.now() < notice) return error('invalid_request', 'The new session time must be at least 12 hours in the future.');
    const month = this.meta.now.slice(0, 7);
    if (this.actions.filter(a => a.type === 'reschedule_session' && a.student_id === session.student_id && a.created_at.slice(0,7) === month).length >= 3) return error('invalid_request', 'This student has reached the limit of 3 reschedules this month.');
    for (const item of matches) item.start = args.new_datetime;
    this.append({ type: 'reschedule_session', session_id: session.session_id, student_id: session.student_id, new_datetime: args.new_datetime, caller_id: caller[role === 'teen' ? 'student_id' : `${role}_id`], created_at: this.meta.now });
    return ok({ session: publicSession(session) });
  }
  escalate(caller, role, args) {
    if (![args.reason,args.summary].every(x => typeof x === 'string' && x.trim())) return error('invalid_request', 'reason and summary must be non-empty strings.');
    const found=this.studentFor(caller,role,args.student_id); if(found.ok===false)return found;
    const task={task_id:`T-${String(this.actions.filter(a=>a.type==='escalate_to_coach').length+1).padStart(4,'0')}`,student_id:found.student.student_id,coach_id:found.student.coach_id,reason:args.reason.trim()};
    this.append({type:'escalate_to_coach',...task,summary:args.summary.trim(),caller_id:caller[role==='teen'?'student_id':`${role}_id`],created_at:this.meta.now}); return ok({task});
  }
  feedback(caller, role, args) {
    if(typeof args.text!=='string'||!args.text.trim())return error('invalid_request','text must be a non-empty string.');
    const found=this.studentFor(caller,role,args.student_id); if(found.ok===false)return found;
    const feedback={feedback_id:`FB-${String(this.actions.filter(a=>a.type==='log_feedback').length+1).padStart(4,'0')}`,student_id:found.student.student_id};
    this.append({type:'log_feedback',...feedback,text:args.text.trim(),caller_id:caller[role==='teen'?'student_id':`${role}_id`],created_at:this.meta.now}); return ok({feedback});
  }
}

function createServer(service = new Service()) {
  return http.createServer((req,res) => {
    const send=(status,payload)=>{res.writeHead(status,{"content-type":"application/json"});res.end(JSON.stringify(payload));};
    if(req.method==='GET'&&req.url==='/tools')return send(200,{tools:toolDefinitions()});
    if(req.method==='POST'&&req.url==='/reset'){service.reset();return send(200,ok({reset:true}));}
    const match=req.method==='POST'&&/^\/tools\/([^/]+)$/.exec(req.url);
    if(!match)return send(404,error('not_found','Endpoint not found.'));
    let raw=''; req.on('data',chunk=>{raw+=chunk;if(raw.length>1e6)req.destroy();}); req.on('end',()=>{try{const result=service.handle(decodeURIComponent(match[1]),JSON.parse(raw));const status=result.ok?200:result.error.code==='forbidden'?403:result.error.code==='not_found'?404:400;send(status,result);}catch{send(400,error('invalid_request','Request body must be valid JSON.'));}});
  });
}
if (require.main === module) createServer().listen(Number(process.env.PORT)||3000, () => console.log(`Alcovia tools listening on port ${Number(process.env.PORT)||3000}`));
module.exports={Service,createServer,toolDefinitions};
