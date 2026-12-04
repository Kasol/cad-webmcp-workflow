import test from 'node:test';
import assert from 'node:assert/strict';
import {createCadWebMcpSession,classifyError,parseToolCatalog} from '../scripts/webmcp-session.mjs';
const origin='https://cad.example.test';
const target={documentId:'a'.repeat(24),workspaceId:'b'.repeat(24),elementId:'c'.repeat(24)};
const names=['cad.page_context','partstudio.capabilities','partstudio.plan_help','partstudio.snapshot','partstudio.geometry','partstudio.measure','partstudio.preview_image','partstudio.preview_sketch','partstudio.create_status','partstudio.build_status','partstudio.export_status','partstudio.create_model','partstudio.create_sketch','partstudio.build','partstudio.export'];
const writeNames=new Set(['partstudio.create_model','partstudio.create_sketch','partstudio.build','partstudio.export']);
const stale=()=>{throw Error('WebMCP tool registration is stale.');};
const plan=commandId=>({defer:true,plan:{schemaVersion:1,name:'sample',commandId,steps:[]}});
const statusSuccess={ok:true,state:'succeeded',result:{target,revision:8}};
function defaultResult(call,f){
 switch(call.operation){
  case 'cad.page_context':return {href:f.url};
  case 'partstudio.capabilities':return {schemaVersion:1,lengthUnit:'m',angleUnit:'rad',append:true};
  case 'partstudio.plan_help':return {ok:true,planSchemaVersion:1,lengthUnit:'m',angleUnit:'rad',topics:[]};
  case 'partstudio.snapshot':return {ok:true,revision:7,features:[]};
  case 'partstudio.geometry':return {ok:true,revision:7,bodies:[]};
  case 'partstudio.measure':return {ok:true,revision:7,valid:true,bounds:{min:[0,0,0],max:[1,1,1]}};
  case 'partstudio.create_status':case 'partstudio.build_status':return structuredClone(statusSuccess);
  case 'partstudio.export_status':return {ok:true,state:'succeeded',exportId:'d'.repeat(24)};
  case 'partstudio.create_model':case 'partstudio.create_sketch':return {ok:true,target:structuredClone(target)};
  case 'partstudio.build':return {ok:true,revision:8,completed:[]};
  case 'partstudio.export':return {ok:true,state:'queued',exportId:'d'.repeat(24)};
  default:return {ok:true,revision:7};
 }
}
function fixture({handler=defaultResult,catalog,fetchFailure,refreshReadContext,sessionOptions={},onEvent}={}){
 const f={url:origin+'/documents?private=never-log-this',fetches:0,binds:0,calls:[],handler};
 const tab={url:async()=>f.url,capabilities:{async get(id){assert.equal(id,'webmcp');return {async fetchTools(){
  const epoch=++f.fetches;await fetchFailure?.(f,epoch);
  const rows=catalog?.(f,epoch)??names.map(name=>({name:name+'__'+epoch,origin,pageUrl:f.url,inputSchema:{type:'object'},annotations:{readOnlyHint:!writeNames.has(name)}}));
  return {description:()=> 'Tools:\n'+JSON.stringify(rows)+'\nUse tools.call().',call:async(name,input,options)=>{const call={name,operation:name.split('__')[0],input:structuredClone(input),options,epoch};f.calls.push(call);return f.handler(call,f);}};
 }}}}};
 f.session=createCadWebMcpSession({expectedOrigin:origin,resolveTab:async()=>{f.binds++;return tab;},onEvent,...(refreshReadContext?{refreshReadContext:context=>refreshReadContext(context,f)}:{}),...sessionOptions});return f;
}
// Tests deliberately invoke the public preparation/discovery/call steps separately.
// Production callers preserve the returned checkpoint between execution cells.
async function attempt(f,operation,input={},{discover=true}={}){
 await f.session.prepareRead(operation,input);if(discover)await f.session.discover();return f.session.read(operation,input);
}
async function query(f,receipt){await f.session.prepareStatus(receipt);await f.session.discover();return f.session.status(receipt);}

test('read requires an explicit reservation and discovery; a stable snapshot is reused',async()=>{
 const f=fixture();await assert.rejects(f.session.read('cad.page_context'),{code:'READ_NOT_PREPARED'});assert.equal(f.calls.length,0);
 const prep=await f.session.prepareRead('cad.page_context');assert.equal(prep.checkpoint.reads[0].attemptsUsed,1);assert.equal(prep.checkpoint.reads[0].inFlight,true);
 await assert.rejects(f.session.read('cad.page_context'),{code:'DISCOVERY_REQUIRED'});assert.equal(f.fetches,0);
 await f.session.discover();assert.equal((await f.session.read('cad.page_context')).href,f.url);
 await f.session.prepareRead('partstudio.capabilities');assert.equal((await f.session.read('partstudio.capabilities')).lengthUnit,'m');assert.equal(f.fetches,1);
 assert.deepEqual(f.calls.map(c=>c.name),['cad.page_context__1','partstudio.capabilities__1']);
});

test('one read failure dispatches once and returns a delay hint without sleeping or retrying',async()=>{
 let release,entered;const hold=new Promise(r=>release=r),started=new Promise(r=>entered=r);
 const f=fixture({handler:async()=>{entered();await hold;throw Error('Operation timed out');}});
 await f.session.prepareRead('cad.page_context');await f.session.discover();const pending=f.session.read('cad.page_context');await started;
 assert.equal(f.calls.length,1);release();await assert.rejects(pending,error=>error.code==='READ_RECOVERY_REQUIRED'&&error.details.retryAfterMs===1000&&error.details.attemptsUsed===1);
 await new Promise(setImmediate);assert.equal(f.calls.length,1);assert.equal(f.fetches,1);
});

test('callers can recover on a later attempt with a new tool name and unchanged input',async()=>{
 const args={target:structuredClone(target),expectedRevision:7};
 const f=fixture({handler:(call,state)=>{if(call.epoch===1)return stale();return defaultResult(call,state);}});
 await assert.rejects(attempt(f,'partstudio.geometry',args),{code:'READ_RECOVERY_REQUIRED'});
 assert.equal((await attempt(f,'partstudio.geometry',args)).revision,7);assert.equal(f.calls.length,2);assert.match(f.calls[1].name,/__2$/);assert.deepEqual(f.calls[0].input,f.calls[1].input);
});

test('repeating read calls, invalidation and discovery cannot reset an exhausted chain',async()=>{
 const f=fixture({handler:stale});
 for(let i=1;i<=4;i++)await assert.rejects(attempt(f,'cad.page_context'),error=>error.code===(i===4?'READ_RECOVERY_EXHAUSTED':'READ_RECOVERY_REQUIRED'));
 const fetches=f.fetches;f.session.invalidate();await f.session.discover();assert.equal(f.fetches,fetches+1);
 for(let i=0;i<3;i++)await assert.rejects(f.session.prepareRead('cad.page_context'),{code:'READ_RECOVERY_EXHAUSTED'});
 assert.equal(f.calls.length,4);
});

test('unrelated successful probes do not clear another read failure budget',async()=>{
 const f=fixture({handler:(call,state)=>call.operation==='cad.page_context'?stale():defaultResult(call,state)});
 for(let i=0;i<4;i++)await assert.rejects(attempt(f,'cad.page_context'));
 await attempt(f,'partstudio.capabilities');await assert.rejects(f.session.prepareRead('cad.page_context'),{code:'READ_RECOVERY_EXHAUSTED'});
});

test('the original limit survives checkpoint restore even when a new instance requests more retries',async()=>{
 const f=fixture({handler:stale});for(let i=0;i<4;i++)await assert.rejects(attempt(f,'cad.page_context'));
 const restored=fixture({sessionOptions:{recoveryCheckpoint:JSON.parse(JSON.stringify(f.session.checkpoint())),maxReadAttempts:6}});
 await assert.rejects(restored.session.prepareRead('cad.page_context'),{code:'READ_RECOVERY_EXHAUSTED'});assert.equal(restored.calls.length,0);assert.equal(restored.fetches,0);
});

test('an interrupted reserved attempt is spent after reset, even if it never reached a Site tool',async()=>{
 const f=fixture();const reserved=await f.session.prepareRead('cad.page_context');assert.equal(f.calls.length,0);
 const restored=fixture({sessionOptions:{recoveryCheckpoint:reserved.checkpoint}});const next=await restored.session.prepareRead('cad.page_context');
 assert.equal(next.attemptsUsed,2);assert.equal(next.checkpoint.reads[0].reason,'RUNTIME_RESET');await restored.session.discover();await restored.session.read('cad.page_context');
 assert.equal(restored.calls.length,1);assert.equal(restored.session.checkpoint().reads.length,0);
});

test('repeated preparation does not double-reserve and changed input cannot consume its ticket',async()=>{
 const f=fixture(),input={target:structuredClone(target),expectedRevision:7};const first=await f.session.prepareRead('partstudio.geometry',input);
 assert.equal((await f.session.prepareRead('partstudio.geometry',input)).attemptsUsed,first.attemptsUsed);await f.session.discover();
 await assert.rejects(f.session.read('partstudio.geometry',{...input,expectedRevision:8}),{code:'READ_INPUT_CHANGED'});assert.equal(f.calls.length,0);
 await f.session.read('partstudio.geometry',input);assert.equal(f.calls.length,1);
});

test('malformed read values and missing handshake fields never log success',async()=>{
 for(const value of [undefined,null,false,[],{},'not JSON','null',{ok:true}]){
  const f=fixture({handler:()=>value});await assert.rejects(attempt(f,'partstudio.capabilities'),{code:'INVALID_READ_RESPONSE'});
  assert.equal(f.session.diagnostics().events.some(e=>e.type==='read.succeeded'),false);await assert.rejects(f.session.prepareRead('partstudio.capabilities'),{code:'READ_RECOVERY_STOPPED'});
 }
 const missing=fixture({handler:()=>({ok:true})});await assert.rejects(attempt(missing,'cad.page_context'),{code:'INVALID_READ_RESPONSE'});
 const valid=fixture({handler:()=>JSON.stringify({schemaVersion:1,lengthUnit:'m',angleUnit:'rad'})});assert.equal((await attempt(valid,'partstudio.capabilities')).lengthUnit,'m');
});

test('invalid terminal status is not treated as a settled write',async()=>{
 const f=fixture({handler:()=>({state:'succeeded'})});const receipt={operation:'partstudio.create_model',commandId:'unknown',origin};
 await assert.rejects(query(f,receipt),{code:'INVALID_READ_RESPONSE'});assert.equal(f.session.checkpoint().writes[0].settled,false);
});

test('ordinary CAD business failures stop, transport failures return one recoverable step',async()=>{
 const business=fixture({handler:()=>({ok:false,code:'STALE_REVISION'})});
 await assert.rejects(attempt(business,'partstudio.geometry',{expectedRevision:7}),error=>error.code==='BUSINESS_FAILURE'&&error.details.businessCode==='STALE_REVISION');assert.equal(business.calls.length,1);
 const network=fixture({handler:()=>({ok:false,code:'WEBMCP_READ_FAILED'})});
 await assert.rejects(attempt(network,'cad.page_context'),error=>error.code==='READ_RECOVERY_REQUIRED'&&error.details.reason==='READ_TRANSPORT_FAILED');assert.equal(network.calls.length,1);
});

test('permission, ownership and UI access denial do not retry; runtime reset consumes a checkpointed step',async()=>{
 for(const [message,code] of [['Permission denied','APPROVAL_DENIED'],['IAB browser belongs to another task','SESSION_OWNERSHIP'],['GetCursorPos failed: 拒绝访问。 (0x80070005)','UI_ACCESS_DENIED']]){
  const f=fixture({handler:()=>{throw Error(message);}});await assert.rejects(attempt(f,'cad.page_context'),{code});assert.equal(f.calls.length,1);
 }
 const reset=fixture({handler:()=>{throw Error('js execution timed out; kernel reset, rerun your request');}});
 await assert.rejects(attempt(reset,'cad.page_context'),error=>error.code==='READ_RECOVERY_REQUIRED'&&error.details.reason==='RUNTIME_RESET');assert.equal(reset.calls.length,1);
});

test('normal navigation requires a new discovery and never silently dispatches an old registration',async()=>{
 const f=fixture();await attempt(f,'cad.page_context');await f.session.prepareRead('cad.page_context');f.url=origin+'/documents/'+target.documentId+'/w/'+target.workspaceId+'/e/'+target.elementId;
 await assert.rejects(f.session.read('cad.page_context'),error=>error.code==='READ_RECOVERY_REQUIRED'&&error.details.reason==='PAGE_CHANGED');assert.equal(f.calls.length,1);
 await attempt(f,'cad.page_context');assert.equal(f.calls.length,2);assert.match(f.calls[1].name,/__2$/);
});

test('discovery errors consume their prepared attempt, including stale before a tool list exists',async()=>{
 const f=fixture({fetchFailure:()=>stale()});for(let i=1;i<=4;i++)await assert.rejects(attempt(f,'cad.page_context'),{code:i===4?'READ_RECOVERY_EXHAUSTED':'READ_RECOVERY_REQUIRED'});
 assert.equal(f.fetches,4);assert.equal(f.calls.length,0);await assert.rejects(f.session.prepareRead('cad.page_context'),{code:'READ_RECOVERY_EXHAUSTED'});
});

test('catalog origin, source, duplicates and read annotations are checked before execution',async()=>{
 const row={name:'cad.page_context__valid',origin,inputSchema:{},annotations:{readOnlyHint:true}};
 const f=fixture({catalog:state=>[{...row,name:'cad.page_context__foreign',origin:'https://other.test',pageUrl:state.url},{...row,name:'cad.page_context__frame',pageUrl:origin+'/frame'},{...row,pageUrl:state.url}]});await attempt(f,'cad.page_context');assert.equal(f.calls[0].name,row.name);
 for(const [rows,code] of [[[],'TOOL_UNAVAILABLE'],[[row,{...row,name:'cad.page_context__another'}],'AMBIGUOUS_TOOL'],[[{...row,annotations:{readOnlyHint:false}}],'TOOL_DEFINITION_CHANGED']]){
  const invalid=fixture({catalog:()=>rows});await assert.rejects(attempt(invalid,'cad.page_context'),{code});assert.equal(invalid.calls.length,0);
 }
 const moved=fixture();moved.url='https://other.test/documents';await assert.rejects(attempt(moved,'cad.page_context'),{code:'ORIGIN_CHANGED'});assert.equal(moved.calls.length,0);
});

test('a refresh is separately reserved, checkpointed and executed once for the chain',async()=>{
 let refreshes=0;const f=fixture({handler:stale,refreshReadContext:async()=>{refreshes++;return true;}});
 await assert.rejects(attempt(f,'cad.page_context'));await assert.rejects(attempt(f,'cad.page_context'));
 const reserved=await f.session.prepareRefresh('cad.page_context');assert.equal(reserved.checkpoint.reads[0].refreshAttempted,true);assert.equal(refreshes,0);
 await f.session.refreshRead('cad.page_context');assert.equal(refreshes,1);await assert.rejects(f.session.prepareRefresh('cad.page_context'),{code:'READ_REFRESH_ALREADY_ATTEMPTED'});
 for(let i=0;i<2;i++)await assert.rejects(attempt(f,'cad.page_context'));await assert.rejects(f.session.prepareRead('cad.page_context'),{code:'READ_RECOVERY_EXHAUSTED'});assert.equal(f.calls.length,4);assert.equal(refreshes,1);
});

test('refresh reservation survives reset, so an interrupted refresh cannot be repeated',async()=>{
 const f=fixture({handler:stale,refreshReadContext:async()=>true});for(let i=0;i<2;i++)await assert.rejects(attempt(f,'cad.page_context'));
 const reserved=await f.session.prepareRefresh('cad.page_context');let refreshes=0;
 const restored=fixture({refreshReadContext:async()=>{refreshes++;return true;},sessionOptions:{recoveryCheckpoint:reserved.checkpoint}});
 await assert.rejects(restored.session.prepareRefresh('cad.page_context'),{code:'READ_REFRESH_ALREADY_ATTEMPTED'});assert.equal(refreshes,0);
 const next=await restored.session.prepareRead('cad.page_context');assert.equal(next.attemptsUsed,3);await restored.session.discover();await restored.session.read('cad.page_context');
});

test('safe refresh can recover discovery failures without executing any hidden Site tool',async()=>{
 let refreshed=false;const f=fixture({fetchFailure:()=>{if(!refreshed)stale();},refreshReadContext:async({tab})=>{assert.equal(await tab.url(),f.url);refreshed=true;return true;}});
 for(let i=0;i<2;i++)await assert.rejects(attempt(f,'cad.page_context'));await f.session.prepareRefresh('cad.page_context');await f.session.refreshRead('cad.page_context');assert.equal(f.calls.length,0);
 await attempt(f,'cad.page_context');assert.equal(f.calls.length,1);assert.equal(f.fetches,3);
});

test('refresh pending or running prevents new writes; decline consumes the single refresh',async()=>{
 let release,entered;const hold=new Promise(r=>release=r),started=new Promise(r=>entered=r);
 const f=fixture({handler:stale,refreshReadContext:async()=>{entered();await hold;return false;}});for(let i=0;i<2;i++)await assert.rejects(attempt(f,'cad.page_context'));
 await f.session.prepareRefresh('cad.page_context');await assert.rejects(f.session.submit('partstudio.create_model',plan('before-refresh')),{code:'READ_REFRESH_IN_PROGRESS'});
 const refreshing=f.session.refreshRead('cad.page_context');await started;await assert.rejects(f.session.submit('partstudio.create_model',plan('during-refresh')),{code:'READ_REFRESH_IN_PROGRESS'});release();assert.equal((await refreshing).refreshed,false);
 await assert.rejects(f.session.prepareRefresh('cad.page_context'),{code:'READ_REFRESH_ALREADY_ATTEMPTED'});assert.equal(f.calls.filter(c=>writeNames.has(c.operation)).length,0);
});

test('failed refresh does not stick its guard, and foreign origin is never reloaded',async()=>{
 const f=fixture({handler:stale,refreshReadContext:async()=>{throw Error('reload failed');}});for(let i=0;i<2;i++)await assert.rejects(attempt(f,'cad.page_context'));await f.session.prepareRefresh('cad.page_context');
 await assert.rejects(f.session.refreshRead('cad.page_context'),{code:'READ_REFRESH_FAILED'});f.handler=defaultResult;await f.session.discover();assert.equal((await f.session.submit('partstudio.create_model',plan('after-failed-refresh'))).ok,true);
 let reloads=0;const foreign=fixture({handler:stale,refreshReadContext:async()=>{reloads++;return true;}});for(let i=0;i<2;i++)await assert.rejects(attempt(foreign,'cad.page_context'));await foreign.session.prepareRefresh('cad.page_context');foreign.url='https://other.test';
 await assert.rejects(foreign.session.refreshRead('cad.page_context'),{code:'READ_REFRESH_FAILED'});assert.equal(reloads,0);
});

test('running and unknown writes block refresh and new stages until status is settled',async()=>{
 const receipt={operation:'partstudio.create_model',commandId:'running',origin};
 const f=fixture({handler:(call,state)=>call.operation==='partstudio.create_model'?{ok:true,state:'running'}:call.operation==='cad.page_context'?stale():defaultResult(call,state),refreshReadContext:async()=>true});await f.session.discover();await f.session.submit('partstudio.create_model',plan('running'));
 for(let i=0;i<2;i++)await assert.rejects(attempt(f,'cad.page_context'));await assert.rejects(f.session.prepareRefresh('cad.page_context'),{code:'REFRESH_BLOCKED_PENDING_WRITE'});
 await assert.rejects(f.session.submit('partstudio.create_model',plan('next')),{code:'PENDING_WRITE'});await query(f,receipt);assert.equal(f.session.checkpoint().writes[0].settled,true);await f.session.prepareRefresh('cad.page_context');
});

test('write timeout is never replayed and status requires its own reserved read',async()=>{
 const f=fixture({handler:(call,state)=>call.operation==='partstudio.create_model'?(()=>{throw Error('timeout');})():defaultResult(call,state)});await f.session.discover();let receipt;
 await assert.rejects(f.session.submit('partstudio.create_model',plan('once')),error=>{receipt=error.details.receipt;return error.code==='UNKNOWN_WRITE_OUTCOME';});assert.equal(f.calls.length,1);
 await assert.rejects(f.session.submit('partstudio.create_model',plan('once')),{code:'SUBMISSION_ALREADY_ATTEMPTED'});await assert.rejects(f.session.status(receipt),{code:'READ_NOT_PREPARED'});
 assert.equal((await query(f,receipt)).state,'succeeded');assert.equal(f.calls.length,2);assert.equal(f.calls[1].input.commandId,'once');
});

test('checkpoint restore blocks duplicate writes and refresh while their outcome remains unknown',async()=>{
 const f=fixture({handler:()=>{throw Error('connection lost');}});await f.session.discover();let receipt;await assert.rejects(f.session.submit('partstudio.create_model',plan('restore-write')),error=>{receipt=error.details.receipt;return true;});
 const restored=fixture({handler:stale,refreshReadContext:async()=>true,sessionOptions:{recoveryCheckpoint:f.session.checkpoint()}});
 await assert.rejects(restored.session.submit('partstudio.create_model',plan('restore-write')),{code:'SUBMISSION_ALREADY_ATTEMPTED'});for(let i=0;i<2;i++)await assert.rejects(attempt(restored,'cad.page_context'));
 await assert.rejects(restored.session.prepareRefresh('cad.page_context'),{code:'REFRESH_BLOCKED_PENDING_WRITE'});assert.equal(restored.calls.length,2);
 const fromReceipt=fixture({handler:stale,refreshReadContext:async()=>true});await fromReceipt.session.prepareStatus(receipt);await assert.rejects(fromReceipt.session.discover().then(()=>fromReceipt.session.status(receipt)));assert.equal(fromReceipt.session.checkpoint().writes[0].settled,false);
});

test('unknown JSON write codes and unrecognizable acknowledgements remain unknown',async()=>{
 for(const [operation,input,code] of [['partstudio.create_model',plan('unknown'),'WEBMCP_CREATE_UNKNOWN'],['partstudio.build',{target,plan:{commandId:'unknown'}},'WEBMCP_COMMIT_UNKNOWN'],['partstudio.export',{target,commandId:'unknown',format:'step'},'WEBMCP_EXPORT_UNKNOWN']]){
  const f=fixture({handler:()=>({ok:false,code})});await f.session.discover();await assert.rejects(f.session.submit(operation,input),error=>error.code==='UNKNOWN_WRITE_OUTCOME'&&error.details.reason===code);assert.equal(f.session.checkpoint().writes[0].settled,false);assert.equal(f.calls.length,1);
 }
 for(const value of [undefined,{},false,[],'not JSON']){const f=fixture({handler:()=>value});await f.session.discover();await assert.rejects(f.session.submit('partstudio.create_model',plan('bad')),{code:'UNKNOWN_WRITE_OUTCOME'});assert.equal(f.calls.length,1);}
});

test('write business failure stays failed and source errors are preserved without diagnostic leakage',async()=>{
 const f=fixture({handler:()=>({ok:false,code:'INVALID_INPUT'})});await f.session.discover();await assert.rejects(f.session.submit('partstudio.create_model',plan('failed')),error=>error.code==='WRITE_FAILED'&&error.result.code==='INVALID_INPUT');assert.equal(f.session.checkpoint().writes[0].settled,true);
 const secret='Bearer TOP_SECRET_KEY';const privateRead=fixture({handler:()=>{throw Error('network '+secret);},onEvent:()=>{throw Error('sink failed');}});
 await assert.rejects(attempt(privateRead,'cad.page_context',{apiKey:secret}),error=>error.code==='READ_RECOVERY_REQUIRED'&&error.cause.message.includes(secret));
 for(const value of [privateRead.session.checkpoint(),privateRead.session.diagnostics()]){const json=JSON.stringify(value);assert.equal(json.includes(secret),false);assert.equal(json.includes('never-log-this'),false);assert.equal(json.includes('apiKey'),false);}
});

test('build and export status keep exact target after navigation; wrong receipt scope is rejected',async()=>{
 for(const operation of ['partstudio.build','partstudio.export']){
  const input=operation==='partstudio.build'?{target:structuredClone(target),plan:{commandId:'targeted',expectedRevision:7}}:{target:structuredClone(target),commandId:'targeted',format:'step'};
  const f=fixture({handler:(call,state)=>call.operation===operation?(()=>{throw Error('timeout');})():defaultResult(call,state)});await f.session.discover();let receipt;await assert.rejects(f.session.submit(operation,input),error=>{receipt=error.details.receipt;return true;});
  input.target.documentId='d'.repeat(24);f.url=origin+'/documents?navigation=1';await query(f,receipt);assert.deepEqual(f.calls[1].input,{commandId:'targeted',target});assert.equal(f.calls[1].operation,operation+'_status');
  await assert.rejects(f.session.prepareStatus({...receipt,origin:'https://other.test'}),{code:'INVALID_RECEIPT'});await assert.rejects(f.session.prepareStatus({...receipt,target:{...target,elementId:'d'.repeat(24)}}),{code:'INVALID_RECEIPT'});
 }
 const f=fixture();await assert.rejects(f.session.submit('partstudio.build',{plan:{commandId:'missing'}}),{code:'EXPLICIT_BUILD_TARGET_REQUIRED'});assert.equal(f.calls.length,0);
});

test('command payload identity is canonical and concurrent duplicate submissions dispatch once',async()=>{
 const f=fixture();await f.session.discover();await f.session.submit('partstudio.create_model',plan('same'));
 await assert.rejects(f.session.submit('partstudio.create_model',plan('same')),{code:'SUBMISSION_ALREADY_ATTEMPTED'});const changed=plan('same');changed.plan.name='changed';await assert.rejects(f.session.submit('partstudio.create_model',changed),{code:'COMMAND_ID_REUSED'});
 await assert.rejects(f.session.submit('partstudio.create_sketch',{commandId:'same'}),{code:'COMMAND_ID_REUSED'});
 const concurrent=fixture();await concurrent.session.discover();const results=await Promise.allSettled([concurrent.session.submit('partstudio.create_model',plan('concurrent')),concurrent.session.submit('partstudio.create_model',plan('concurrent'))]);assert.equal(results.filter(r=>r.status==='fulfilled').length,1);assert.equal(concurrent.calls.length,1);
});

test('user intervention can explicitly start a new recovery round without clearing write receipts',async()=>{
 const f=fixture({handler:stale});for(let i=0;i<4;i++)await assert.rejects(attempt(f,'cad.page_context'));
 await assert.rejects(f.session.resetReadRecovery('cad.page_context',{},'just-rebound'),{code:'RESET_REASON_REQUIRED'});
 f.handler=defaultResult;await f.session.resetReadRecovery('cad.page_context',{},'CLIENT_UPDATED');assert.equal((await f.session.prepareRead('cad.page_context')).attemptsUsed,1);await f.session.discover();await f.session.read('cad.page_context');
});

test('checkpoint, catalog and option validation reject malformed state',()=>{
 assert.throws(()=>fixture({sessionOptions:{maxReadAttempts:0}}),{code:'INVALID_RETRY_BUDGET'});assert.throws(()=>fixture({sessionOptions:{refreshReadContext:42}}),{code:'INVALID_RECOVERY_CALLBACK'});assert.throws(()=>fixture({sessionOptions:{recoveryCheckpoint:{schemaVersion:1,origin:'https://other.test',reads:[],writes:[]}}}),{code:'INVALID_CHECKPOINT'});
 const row={name:'cad.page_context__one',description:'[nested] and escaped "quotes"',inputSchema:{type:'object',properties:{x:{enum:['[',']']}}}};
 assert.deepEqual(parseToolCatalog('Tools:\n'+JSON.stringify([row])+'\nUse tools.call().'),[row]);assert.throws(()=>parseToolCatalog('no catalog'),{code:'UNSUPPORTED_CATALOG'});assert.throws(()=>parseToolCatalog(JSON.stringify([row,row])),{code:'AMBIGUOUS_TOOL'});assert.equal(classifyError(Error('kernel reset')),'RUNTIME_RESET');
});
