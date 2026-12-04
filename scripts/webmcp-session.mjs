/** Optional public-browser-API adapter. No HTTP, disk, telemetry or retry loop. */
const READS = new Set([
  'cad.page_context','partstudio.capabilities','partstudio.plan_help',
  'partstudio.snapshot','partstudio.geometry','partstudio.measure',
  'partstudio.preview_image','partstudio.preview_sketch',
  'partstudio.create_status','partstudio.build_status','partstudio.export_status'
]);
const WRITES = new Set(['partstudio.create_model','partstudio.create_sketch','partstudio.build','partstudio.export']);
const RECOVERABLE = new Set(['STALE_REGISTRATION','PAGE_CHANGED','APPROVAL_PAGE_CHANGED','INVALID_HANDLE','TIMEOUT','NETWORK','READ_TRANSPORT_FAILED','RUNTIME_RESET']);
const UNKNOWN_WRITE_CODES = new Set(['WEBMCP_CREATE_UNKNOWN','WEBMCP_COMMIT_UNKNOWN','WEBMCP_EXPORT_UNKNOWN']);
const TERMINAL = new Set(['succeeded','failed','cancelled']);
const TARGET_FIELDS = ['documentId','workspaceId','elementId'];
const id = value => typeof value === 'string' && /^[a-f0-9]{24}$/.test(value);
const targetValid = value => TARGET_FIELDS.every(field => id(value?.[field]));
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const revision = value => Number.isSafeInteger(value) && value >= 0;

export class WorkflowError extends Error {
  constructor(code, details = {}, cause) {
    super(code, cause === undefined ? undefined : {cause});
    this.name = 'WorkflowError';this.code = code;this.details = details;
  }
}
export function classifyError(error) {
  if (error instanceof WorkflowError) return error.code;
  const text = String(error?.message ?? error);
  if (/kernel(?: state)?(?: was)? reset|execution environment.*reset/i.test(text)) return 'RUNTIME_RESET';
  if (/belongs to another task|session.*(?:ownership|mismatch)/i.test(text)) return 'SESSION_OWNERSHIP';
  if (/GetCursorPos.*(?:denied|拒绝访问|0x80070005)/i.test(text)) return 'UI_ACCESS_DENIED';
  if (/approval.*(?:denied|rejected)|permission denied|access denied|not authorized/i.test(text)) return 'APPROVAL_DENIED';
  if (/current page changed while waiting for approval/i.test(text)) return 'APPROVAL_PAGE_CHANGED';
  if (/approval.*did not grant/i.test(text)) return 'APPROVAL_DENIED';
  if (/tool registration is stale|not available in this snapshot|invalid.*tool.*snapshot/i.test(text)) return 'STALE_REGISTRATION';
  if (/tab (?:not found|.*closed)|invalid (?:tab|page|handle)|stale (?:tab|page|handle)|target closed/i.test(text)) return 'INVALID_HANDLE';
  if (/timed out|timeout/i.test(text)) return 'TIMEOUT';
  if (/network|failed to fetch|connection|502|503/i.test(text)) return 'NETWORK';
  return 'OTHER';
}
export function parseToolCatalog(description) {
  if (typeof description !== 'string') throw new WorkflowError('UNSUPPORTED_CATALOG');
  const start = description.indexOf('[');
  if (start < 0) throw new WorkflowError('UNSUPPORTED_CATALOG');
  let depth = 0, quoted = false, escaped = false;
  for (let i=start;i<description.length;i++) {
    const c=description[i];
    if (quoted) {if(escaped)escaped=false;else if(c==='\\')escaped=true;else if(c==='"')quoted=false;continue;}
    if(c==='"')quoted=true;else if(c==='[')depth++;
    else if(c===']'&&--depth===0){
      let rows;try{rows=JSON.parse(description.slice(start,i+1));}catch{throw new WorkflowError('UNSUPPORTED_CATALOG');}
      if(!Array.isArray(rows)||rows.some(row=>!row||typeof row.name!=='string'||! /^[\w.:-]{1,256}$/.test(row.name)))throw new WorkflowError('UNSUPPORTED_CATALOG');
      if(new Set(rows.map(row=>row.name)).size!==rows.length)throw new WorkflowError('AMBIGUOUS_TOOL');
      return rows;
    }
  }
  throw new WorkflowError('UNSUPPORTED_CATALOG');
}
const normalize = value => {if(typeof value!=='string')return value;try{return JSON.parse(value);}catch{return value;}};
const businessCode = result => typeof result?.code==='string'&&/^[A-Z][A-Z0-9_]{0,95}$/.test(result.code)?result.code:'BUSINESS_FAILURE';
function checkedUrl(value,origin){let url;try{url=new URL(value);}catch{throw new WorkflowError('PAGE_URL_UNAVAILABLE');}if(url.origin!==origin)throw new WorkflowError('ORIGIN_CHANGED');return url;}
const pageKind = url => /\/documents\/[^/]+\/(?:w|v|m)\//.test(url.pathname)?'cad-document':/\/documents\/?$/.test(url.pathname)?'document-list':'other';
async function fingerprint(origin,kind,operation,input){
  let json;try{json=JSON.stringify([origin,kind,operation,input],(_key,value)=>record(value)?Object.fromEntries(Object.entries(value).sort(([a],[b])=>a<b?-1:a>b?1:0)):value);}catch{throw new WorkflowError('INVALID_INPUT');}
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(json));
  return Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
}
function validateRead(operation,result,origin){
  let valid=record(result)&&Object.keys(result).length>0&&result.isError!==true;
  if(valid)switch(operation){
    case 'cad.page_context':valid=typeof result.href==='string';if(valid)checkedUrl(result.href,origin);break;
    case 'partstudio.capabilities':valid=result.schemaVersion===1&&typeof result.lengthUnit==='string'&&typeof result.angleUnit==='string';break;
    case 'partstudio.plan_help':valid=result.planSchemaVersion===1&&typeof result.lengthUnit==='string'&&typeof result.angleUnit==='string';break;
    case 'partstudio.snapshot':valid=revision(result.revision)&&Array.isArray(result.features);break;
    case 'partstudio.geometry':valid=revision(result.revision)&&Array.isArray(result.bodies);break;
    case 'partstudio.measure':valid=revision(result.revision)&&typeof result.valid==='boolean'&&['min','max'].every(key=>Array.isArray(result.bounds?.[key])&&result.bounds[key].length===3&&result.bounds[key].every(Number.isFinite));break;
    case 'partstudio.create_status':
    case 'partstudio.build_status':
      valid=['running','succeeded','failed'].includes(result.state);
      if(result.state==='succeeded')valid=valid&&(operation==='partstudio.create_status'?targetValid(result.result?.target):revision(result.result?.revision));
      if(result.state==='failed')valid=valid&&record(result.failure)&&typeof result.failure.code==='string';break;
    case 'partstudio.export_status':valid=['submitting','queued','running','succeeded','failed','cancelled'].includes(result.state);break;
  }
  if(!valid)throw new WorkflowError('INVALID_READ_RESPONSE',{operation});
}

export function createCadWebMcpSession({expectedOrigin,resolveTab,waitForReady=async()=>{},onEvent,timeoutMs=15000,maxReadAttempts=4,refreshReadContext,recoveryCheckpoint}={}){
  let origin;try{origin=new URL(expectedOrigin).origin;}catch{throw new WorkflowError('EXPECTED_ORIGIN_REQUIRED');}
  if(typeof resolveTab!=='function')throw new WorkflowError('RESOLVE_TAB_REQUIRED');
  if(!Number.isFinite(timeoutMs)||timeoutMs<=0)throw new WorkflowError('INVALID_TIMEOUT');
  if(!Number.isInteger(maxReadAttempts)||maxReadAttempts<1||maxReadAttempts>6)throw new WorkflowError('INVALID_RETRY_BUDGET');
  if(refreshReadContext!==undefined&&typeof refreshReadContext!=='function')throw new WorkflowError('INVALID_RECOVERY_CALLBACK');
  let tab,snapshot,definitions,pageUrl,generation=0,dropped=0,preparedRead,preparedRefresh,refreshingPage=false,discovering=false,submitting=false;
  const events=[],chains=new Map(),submissions=new Map();
  function emit(type,data={}){
    const event={time:new Date().toISOString(),type,origin,generation};
    for(const key of ['operation','toolName','reason','attempt','toolCount','pageKind','durationMs','businessCode'])if(['string','number'].includes(typeof data[key]))event[key]=data[key];
    if(typeof data.commandId==='string'&&/^[\w.:-]{1,96}$/.test(data.commandId))event.commandId=data.commandId;
    events.push(event);if(events.length>200){events.shift();dropped++;}
    try{onEvent?.(Object.freeze({...event}))?.catch?.(()=>{});}catch{}
  }
  function receiptFor(operation,input){
    const commandId=['partstudio.create_model','partstudio.build'].includes(operation)?input?.plan?.commandId:input?.commandId;
    if(typeof commandId!=='string'||!commandId.trim())throw new WorkflowError('COMMAND_ID_REQUIRED');
    const receipt={operation,commandId,origin};
    if(['partstudio.export','partstudio.build'].includes(operation)){
      if(!targetValid(input?.target))throw new WorkflowError(operation==='partstudio.build'?'EXPLICIT_BUILD_TARGET_REQUIRED':'EXPLICIT_EXPORT_TARGET_REQUIRED');
      receipt.target=structuredClone(input.target);
    }
    return receipt;
  }
  function checkReceipt(receipt){
    if(!record(receipt)||receipt.origin!==origin||!WRITES.has(receipt.operation)||typeof receipt.commandId!=='string'||!receipt.commandId.trim())throw new WorkflowError('INVALID_RECEIPT');
    if(['partstudio.export','partstudio.build'].includes(receipt.operation)&&!targetValid(receipt.target))throw new WorkflowError('INVALID_RECEIPT');
  }
  if(recoveryCheckpoint!==undefined){
    const cp=recoveryCheckpoint;
    if(!record(cp)||cp.schemaVersion!==1||cp.origin!==origin||!Array.isArray(cp.reads)||!Array.isArray(cp.writes))throw new WorkflowError('INVALID_CHECKPOINT');
    for(const row of cp.reads){
      if(!record(row)||! /^[a-f0-9]{64}$/.test(row.key)||!READS.has(row.operation)||!Number.isInteger(row.limit)||row.limit<1||row.limit>6||!Number.isInteger(row.attemptsUsed)||row.attemptsUsed<0||row.attemptsUsed>row.limit||typeof row.refreshAttempted!=='boolean'||typeof row.inFlight!=='boolean'||(row.reason!==null&&!(typeof row.reason==='string'&&/^[A-Z][A-Z0-9_]{0,95}$/.test(row.reason)))||typeof row.stopped!=='boolean'||chains.has(row.key))throw new WorkflowError('INVALID_CHECKPOINT');
      chains.set(row.key,{key:row.key,operation:row.operation,limit:row.limit,attemptsUsed:row.attemptsUsed,refreshAttempted:row.refreshAttempted,stopped:row.stopped,inFlight:false,reason:row.inFlight?'RUNTIME_RESET':row.reason});
    }
    for(const row of cp.writes){
      if(!record(row)||typeof row.settled!=='boolean'||(row.payload!==null&&! /^[a-f0-9]{64}$/.test(row.payload)))throw new WorkflowError('INVALID_CHECKPOINT');
      checkReceipt(row.receipt);if(submissions.has(row.receipt.commandId))throw new WorkflowError('INVALID_CHECKPOINT');
      submissions.set(row.receipt.commandId,structuredClone(row));
    }
  }
  function checkpoint(){return {schemaVersion:1,origin,reads:[...chains.values()].map(row=>({...row})),writes:[...submissions.values()].map(row=>({receipt:structuredClone(row.receipt),payload:row.payload??null,settled:row.settled}))};}
  function invalidate(){tab=snapshot=definitions=pageUrl=undefined;}
  function chainDetails(chain){const limit=Math.min(chain.limit,maxReadAttempts);return {operation:chain.operation,reason:chain.reason,attemptsUsed:chain.attemptsUsed,attemptsRemaining:Math.max(0,limit-chain.attemptsUsed),retryAfterMs:chain.reason?Math.min(4000,1000*2**Math.max(0,chain.attemptsUsed-1)):0};}
  function available(chain){
    if(chain.stopped)throw new WorkflowError('READ_RECOVERY_STOPPED',chainDetails(chain));
    if(chain.attemptsUsed>=Math.min(chain.limit,maxReadAttempts))throw new WorkflowError('READ_RECOVERY_EXHAUSTED',chainDetails(chain));
  }
  function failRead(error){
    const job=preparedRead;preparedRead=undefined;const chain=job.chain,reason=classifyError(error);
    chain.inFlight=false;chain.reason=reason;chain.stopped=!RECOVERABLE.has(reason);invalidate();
    emit('read.failed',{operation:job.operation,reason,attempt:chain.attemptsUsed});
    if(chain.stopped)throw error instanceof WorkflowError?error:new WorkflowError(reason,{operation:job.operation},error);
    const details={...chainDetails(chain),checkpoint:checkpoint()};
    throw new WorkflowError(details.attemptsRemaining?'READ_RECOVERY_REQUIRED':'READ_RECOVERY_EXHAUSTED',details,error);
  }
  async function discover(){
    if(submitting||discovering||refreshingPage||preparedRefresh||preparedRead?.running)throw new WorkflowError('SESSION_BUSY');
    discovering=true;invalidate();
    try{
      tab=await resolveTab();await waitForReady(tab);const before=checkedUrl(await tab.url(),origin);
      const next=await(await tab.capabilities.get('webmcp')).fetchTools(),catalog=parseToolCatalog(next.description());
      const after=checkedUrl(await tab.url(),origin);if(before.href!==after.href)throw new WorkflowError('PAGE_CHANGED');
      snapshot=next;definitions=catalog;pageUrl=after.href;generation++;
      emit('discovery.succeeded',{toolCount:catalog.length,pageKind:pageKind(after)});return structuredClone(catalog);
    }catch(error){invalidate();emit('discovery.failed',{reason:classifyError(error)});if(preparedRead)failRead(error);throw error instanceof WorkflowError?error:new WorkflowError(classifyError(error),{},error);}
    finally{discovering=false;}
  }
  async function currentSnapshot(){if(!snapshot)throw new WorkflowError('DISCOVERY_REQUIRED');const current=checkedUrl(await tab.url(),origin);if(current.href!==pageUrl){invalidate();throw new WorkflowError('PAGE_CHANGED');}}
  function select(operation){
    const rows=definitions.filter(row=>(row.name===operation||row.name.startsWith(operation+'__'))&&(!row.origin||row.origin===origin)&&(!row.pageUrl||row.pageUrl===pageUrl));
    if(!rows.length)throw new WorkflowError('TOOL_UNAVAILABLE',{operation});if(rows.length!==1)throw new WorkflowError('AMBIGUOUS_TOOL',{operation});return rows[0];
  }
  async function prepareRead(operation,input={}){
    if(!READS.has(operation))throw new WorkflowError('NOT_A_READ_OPERATION');
    const args=structuredClone(input),key=await fingerprint(origin,'read',operation,args);
    if(submitting||discovering||refreshingPage||preparedRefresh||preparedRead?.running)throw new WorkflowError('SESSION_BUSY');
    if(preparedRead){if(preparedRead.key!==key)throw new WorkflowError('READ_ATTEMPT_PENDING');return {...chainDetails(preparedRead.chain),checkpoint:checkpoint()};}
    const chain=chains.get(key)??{key,operation,limit:maxReadAttempts,attemptsUsed:0,refreshAttempted:false,inFlight:false,reason:null,stopped:false};
    available(chain);chain.attemptsUsed++;chain.inFlight=true;chains.set(key,chain);preparedRead={key,operation,args,chain,running:false};
    emit('read.reserved',{operation,attempt:chain.attemptsUsed});return {...chainDetails(chain),checkpoint:checkpoint()};
  }
  async function read(operation,input={}){
    if(!READS.has(operation))throw new WorkflowError('NOT_A_READ_OPERATION');
    const key=await fingerprint(origin,'read',operation,input),job=preparedRead;
    if(!job)throw new WorkflowError('READ_NOT_PREPARED');if(job.running||discovering||refreshingPage||preparedRefresh)throw new WorkflowError('SESSION_BUSY');
    if(job.key!==key)throw new WorkflowError('READ_INPUT_CHANGED');
    if(!snapshot)throw new WorkflowError('DISCOVERY_REQUIRED');
    job.running=true;const start=Date.now();
    try{
      await currentSnapshot();const tool=select(operation);if(tool.annotations?.readOnlyHint===false)throw new WorkflowError('TOOL_DEFINITION_CHANGED');
      emit('read.attempt',{operation,toolName:tool.name,attempt:job.chain.attemptsUsed});
      const result=normalize(await snapshot.call(tool.name,structuredClone(job.args),{timeoutMs}));
      if(result?.ok===false){if(businessCode(result)==='WEBMCP_READ_FAILED')throw new WorkflowError('READ_TRANSPORT_FAILED');const error=new WorkflowError('BUSINESS_FAILURE',{operation,businessCode:businessCode(result)});error.result=result;throw error;}
      validateRead(operation,result,origin);chains.delete(key);preparedRead=undefined;emit('read.succeeded',{operation,durationMs:Date.now()-start});return result;
    }catch(error){failRead(error);}
  }
  async function prepareRefresh(operation,input={}){
    const key=await fingerprint(origin,'read',operation,input),chain=chains.get(key);
    if(!chain||chain.reason!=='STALE_REGISTRATION'||chain.attemptsUsed<2)throw new WorkflowError('READ_REFRESH_NOT_READY');
    if(submitting||preparedRead||preparedRefresh||discovering||refreshingPage)throw new WorkflowError('SESSION_BUSY');available(chain);
    if(chain.refreshAttempted)throw new WorkflowError('READ_REFRESH_ALREADY_ATTEMPTED');
    if(typeof refreshReadContext!=='function')throw new WorkflowError('READ_REFRESH_UNAVAILABLE');
    if([...submissions.values()].some(row=>!row.settled))throw new WorkflowError('REFRESH_BLOCKED_PENDING_WRITE');
    chain.refreshAttempted=true;preparedRefresh={key,chain,operation};return {operation,checkpoint:checkpoint()};
  }
  async function refreshRead(operation,input={}){
    const key=await fingerprint(origin,'read',operation,input),job=preparedRefresh;
    if(!job||job.key!==key)throw new WorkflowError('READ_REFRESH_NOT_PREPARED');if(refreshingPage)throw new WorkflowError('SESSION_BUSY');
    refreshingPage=true;
    try{
      const refreshTab=tab??await resolveTab();checkedUrl(await refreshTab.url(),origin);
      const refreshed=await refreshReadContext({tab:refreshTab,operation,reason:job.chain.reason});
      invalidate();emit(refreshed===true?'read.refreshed':'read.refresh_declined',{operation});return {refreshed:refreshed===true};
    }catch(error){job.chain.stopped=true;job.chain.reason='READ_REFRESH_FAILED';throw new WorkflowError('READ_REFRESH_FAILED',{operation},error);}
    finally{preparedRefresh=undefined;refreshingPage=false;}
  }
  async function resetReadRecovery(operation,input={},reason){
    if(!['CLIENT_UPDATED','USER_REQUESTED','NEW_TASK'].includes(reason))throw new WorkflowError('RESET_REASON_REQUIRED');
    if(submitting||preparedRead||preparedRefresh||discovering||refreshingPage)throw new WorkflowError('SESSION_BUSY');
    chains.delete(await fingerprint(origin,'read',operation,input));invalidate();emit('read.recovery_reset',{operation,reason});
  }
  function writeRecognized(operation,result){
    if(!record(result)||Object.keys(result).length===0||result.isError===true)return false;
    if(result.ok===false)return true;
    if(typeof result.state==='string')return ['running','submitting','queued','succeeded','failed','cancelled'].includes(result.state);
    return operation==='partstudio.build'?revision(result.revision):targetValid(result.target);
  }
  const settledResult=result=>typeof result?.state==='string'?TERMINAL.has(result.state):targetValid(result?.target)||revision(result?.revision);
  async function submit(operation,input){
    if(!WRITES.has(operation))throw new WorkflowError('UNSUPPORTED_SUBMISSION');
    if(refreshingPage||preparedRefresh)throw new WorkflowError('READ_REFRESH_IN_PROGRESS');
    if(submitting||preparedRead||discovering)throw new WorkflowError('SESSION_BUSY');
    const args=structuredClone(input),receipt=receiptFor(operation,args),payload=await fingerprint(origin,'write',operation,args);
    if(refreshingPage||preparedRefresh||preparedRead||discovering)throw new WorkflowError('SESSION_BUSY');
    const old=submissions.get(receipt.commandId);
    if(old)throw new WorkflowError(old.receipt.operation===operation&&(!old.payload||old.payload===payload)?'SUBMISSION_ALREADY_ATTEMPTED':'COMMAND_ID_REUSED',{receipt:structuredClone(old.receipt)});
    if(submitting||[...submissions.values()].some(row=>!row.settled))throw new WorkflowError('PENDING_WRITE');
    const entry={receipt,payload,settled:false};submissions.set(receipt.commandId,entry);submitting=true;
    try {
    let tool;try{await currentSnapshot();tool=select(operation);}catch(error){submissions.delete(receipt.commandId);throw error;}
    emit('write.attempt',{operation,toolName:tool.name,commandId:receipt.commandId});let result;
    try{result=normalize(await snapshot.call(tool.name,args,{timeoutMs}));}
    catch(error){invalidate();emit('write.unknown',{operation,reason:classifyError(error),commandId:receipt.commandId});throw new WorkflowError('UNKNOWN_WRITE_OUTCOME',{receipt:structuredClone(receipt),reason:classifyError(error)},error);}
    if(!writeRecognized(operation,result)||(result.ok===false&&UNKNOWN_WRITE_CODES.has(businessCode(result)))){
      const reason=result?.ok===false?businessCode(result):'UNRECOGNIZED_RESULT';invalidate();emit('write.unknown',{operation,reason,commandId:receipt.commandId});const error=new WorkflowError('UNKNOWN_WRITE_OUTCOME',{receipt:structuredClone(receipt),reason});error.result=result;throw error;
    }
    if(result.ok===false){entry.settled=true;const error=new WorkflowError('WRITE_FAILED',{receipt:structuredClone(receipt),businessCode:businessCode(result)});error.result=result;throw error;}
    entry.settled=settledResult(result);emit('write.acknowledged',{operation,commandId:receipt.commandId});return result;
    } finally { submitting=false; }
  }
  function statusQuery(receipt){
    checkReceipt(receipt);const old=submissions.get(receipt.commandId);
    if(old&&(old.receipt.operation!==receipt.operation||TARGET_FIELDS.some(key=>old.receipt.target?.[key]!==receipt.target?.[key])))throw new WorkflowError('INVALID_RECEIPT');
    const entry=old??{receipt:structuredClone(receipt),payload:null,settled:false};if(!old)submissions.set(receipt.commandId,entry);
    return {entry,operation:receipt.operation==='partstudio.export'?'partstudio.export_status':receipt.operation==='partstudio.build'?'partstudio.build_status':'partstudio.create_status',input:{commandId:receipt.commandId,...(receipt.target?{target:structuredClone(receipt.target)}:{})}};
  }
  async function prepareStatus(receipt){const query=statusQuery(receipt);return prepareRead(query.operation,query.input);}
  async function status(receipt){const query=statusQuery(receipt);const result=await read(query.operation,query.input);query.entry.settled=settledResult(result);return result;}
  return {discover,invalidate,prepareRead,read,prepareRefresh,refreshRead,resetReadRecovery,submit,prepareStatus,status,checkpoint,diagnostics:()=>({origin,generation,droppedEvents:dropped,events:structuredClone(events)})};
}
