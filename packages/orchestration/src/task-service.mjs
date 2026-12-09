import { randomUUID } from 'node:crypto'
import { PolicyError } from '../../capability-broker/src/authority.mjs'
import { canonicalTaskJson, taskHash, taskRef, parseTaskSubmit, parseTaskReference, parseTaskRetry, parseTaskReconcile, parseLegacyTaskRetry, parseTaskPlan, validateTaskPlan } from './task-contract.mjs'
import {withinTaskAdmission} from './task-admission.mjs'
import {hasExternalEffect, requiresStopProof} from './stop-proof.mjs'

const fail=code=>{throw new PolicyError(code)}

/** A single runner with registered effect-bound backends; disconnect never owns the task signal. */
export function createTaskService({journal,authority,directory,backends,within=(subject,signal,work)=>work(),now=Date.now,runnerTtlMs=15_000,taskTtlMs=120_000,maxActive=4,executionLeaseMs=30_000,concurrencyFor=()=>1,planTargetsFor=subject=>[authority.describe(subject).botId],onRunnerEvent=()=>{},requireStopProof=false}) {
  if(!Number.isSafeInteger(runnerTtlMs)||runnerTtlMs<500||runnerTtlMs>60_000||!Number.isSafeInteger(taskTtlMs)||taskTtlMs<1||taskTtlMs>7_200_000||!Number.isSafeInteger(maxActive)||maxActive<1||maxActive>4||!Number.isSafeInteger(executionLeaseMs)||executionLeaseMs<100||executionLeaseMs>300_000||typeof authority.renew!=='function'||typeof concurrencyFor!=='function')fail('INVALID_TASK_SERVICE_LIMIT')
  const registry=new Map()
  for(const backend of backends) {
    if(backend.atomicAdmission===true&&journal.supportsAtomicAdmission!==true)fail('TASK_ATOMIC_CONNECTION_REQUIRED')
    taskRef(backend.id);taskRef(backend.version);taskRef(backend.machineId);taskRef(backend.workspaceId)
    for(const key of ['capability','retryCapability'])if(typeof backend[key]!=='string'||!backend[key]||backend[key].length>256)fail('INVALID_TASK_BACKEND')
    if((backend.reconcile!==undefined||backend.reconcileCapability!==undefined)&&(typeof backend.reconcile!=='function'||typeof backend.reconcileCapability!=='string'||!backend.reconcileCapability||backend.reconcileCapability.length>256))fail('INVALID_TASK_BACKEND')
    if(registry.has(backend.id)||!['read','workspace-write'].includes(backend.effect)||!['local','remote'].includes(backend.location)||typeof backend.parse!=='function'||typeof backend.run!=='function'||backend.targetFor!==undefined&&typeof backend.targetFor!=='function')fail('INVALID_TASK_BACKEND')
    const botTurn=backend.id==='bot-turn-write'&&backend.writeContract==='tracked-bot-turn-v1'
    if(backend.effect==='workspace-write'&&((!botTurn&&!['scoped-remote-file-v1','scoped-remote-command-v1'].includes(backend.writeContract))||!botTurn&&backend.location!=='remote'||typeof backend.targetFor!=='function'||typeof backend.canObserve!=='function'||typeof backend.reconcile!=='function'))fail('INVALID_TASK_BACKEND')
    // A backend whose effects can land outside this process must be able to
    // prove a stop, or a failed attempt is retried on a guess. A deployment
    // turns this on so a new writer is refused at registration instead of
    // discovered at the first retry; unit fixtures register synthetic ids.
    if(requireStopProof&&hasExternalEffect(backend)&&!requiresStopProof(backend.id))fail('STOP_PROOF_BACKEND_UNREGISTERED')
    registry.set(backend.id,backend)
  }
  const target=backend=>({backend:backend.id,version:backend.version,effect:backend.effect,machineId:backend.machineId,workspaceId:backend.workspaceId,location:backend.location,capability:backend.capability,retryCapability:backend.retryCapability,model:backend.model??null,...(backend.reconcileCapability?{reconcileCapability:backend.reconcileCapability}:{})})
  const resolvedTarget=(backend,subject,input)=>{
    const base=target(backend);if(!backend.targetFor)return base
    const value=backend.targetFor(subject,input)
    const botTurn=['bot-turn-read','bot-turn-write'].includes(backend.id)
    if(!value||Object.keys(value).some(k=>!['machineId','workspaceId','remoteMachineRevision','remoteBindingRevision',...(botTurn?['location']:[])].includes(k))
      ||value.location!==undefined&&!['local','remote'].includes(value.location))fail('INVALID_TASK_BACKEND_TARGET')
    taskRef(value.machineId);taskRef(value.workspaceId)
    for(const key of ['remoteMachineRevision','remoteBindingRevision'])if(!Number.isSafeInteger(value[key])||value[key]<1)fail('INVALID_TASK_BACKEND_TARGET')
    return {...base,...value}
  }
  const owner=(subject,capability)=>{authority.assertTool(subject,capability);return authority.describe(subject).botId}
  const planReference=request=>{
    const value=JSON.parse(canonicalTaskJson(request))
    if(!value||Object.keys(value).length!==1||!Object.hasOwn(value,'planId'))fail('INVALID_TASK_REQUEST')
    return taskRef(value.planId)
  }
  const active=new Map()
  const observations=new Map()
  let identity,heartbeat,stopped=false,pumping=false,scheduled=false,closing
  // A runner that dies silently is the worst state this service can reach: the
  // Host keeps accepting work nobody will claim. Every stop therefore carries a
  // reason, and the reason survives until the runner is rebuilt.
  let stopState=null,restarts=0,lastRenewAt=null
  const runnerEvents=[]
  const record=(event,detail={})=>{
    const entry=Object.freeze({at:now(),event,...detail})
    runnerEvents.push(entry)
    while(runnerEvents.length>32)runnerEvents.shift()
    try{onRunnerEvent(entry)}catch{}
    return entry
  }
  const writable=()=>{if(stopped||!identity)fail('TASK_RUNNER_UNAVAILABLE')}
  // A refusal has to say which check refused it. `gate` is the checkpoint name,
  // so a blocked task's record answers "not allowed" and "not allowed by what".
  const gate=(name,work)=>{try{return work()}catch(error){if(error instanceof PolicyError&&!error.gate)error.gate=name;throw error}}
  const admit=(subject,payload,retry=false)=>{
    gate('task/execute',()=>authority.assertTool(subject,'task/execute'))
    const backend=registry.get(payload.backend)
    if(!backend||taskHash(resolvedTarget(backend,subject,payload.input))!==payload.targetHash)fail('TASK_BACKEND_CHANGED')
    gate('backend/capability',()=>authority.assertTool(subject,backend.capability))
    if(retry)gate('backend/retry-capability',()=>authority.assertTool(subject,backend.retryCapability))
    if(backend.model)gate('backend/model-route',()=>authority.assertModel(subject,backend.model.provider,backend.model.model))
    gate('backend/input',()=>backend.parse(JSON.parse(canonicalTaskJson(payload.input))))
    return backend
  }
  const stopRunner=(reason='TASK_RUNNER_STOPPED',detail={})=>{
    if(stopped){stopState??=Object.freeze({code:reason,at:now(),...detail});return}
    stopped=true;stopState=Object.freeze({code:reason,at:now(),generation:identity?.generation??null,...detail})
    clearInterval(heartbeat);heartbeat=undefined
    for(const entry of active.values())entry.controller.abort(new PolicyError('STALE_TASK_RUNNER'))
    for(const entry of observations.values())entry.controller.abort(new PolicyError('STALE_TASK_RUNNER'))
    record('runner.stopped',stopState)
  }
  const execute=async(subject,task,backend,controller)=>{
    const binding={taskId:task.taskId,attemptId:task.attemptId,machineId:task.input.target.machineId,workspaceId:task.input.target.workspaceId,location:task.input.target.location}
    let lease,result,outcome,observedResult,renewal,admission,executionSignal,backendStarted=false,backendClosed=false
    // Every checkpoint writes its verdict before the work continues, so "was it
    // allowed" and "did it run" stay two separate answers. A refusal that ends
    // the attempt is still finished through `finish`; this only records it.
    const gates=[]
    const decide=(gateName,allowed,detail={})=>{
      const verdict=Object.freeze({gate:gateName,allowed,...detail})
      gates.push(verdict)
      try{journal.note(identity,task.ownerBotId,task.taskId,task.attemptId,'gate',now(),verdict)}catch{}
      return verdict
    }
    const timer=setTimeout(()=>controller.abort(new PolicyError('TASK_DEADLINE')),Math.max(1,task.deadlineAt-now()))
    try {
      if(backend.atomicAdmission===true)admission=journal.createAdmission(identity,task.ownerBotId,task.taskId,task.attemptId,now,()=>{
        controller.signal.throwIfAborted();executionSignal?.throwIfAborted();admit(subject,task.input)
      })
      decide('authorize',true,{effect:backend.effect,location:backend.location})
      try{
        lease=gate('execution/lease',()=>authority.issue(subject,{binding,tools:['task/execute',backend.capability],ttlMs:Math.max(1,Math.min(executionLeaseMs,task.deadlineAt-now()))}))
      }catch(error){decide('execution/lease',false,{code:error?.code??'LEASE_FAILED'});throw error}
      decide('execution/lease',true)
      renewal=setInterval(()=>{
        try{if(task.deadlineAt<=now())throw new PolicyError('TASK_DEADLINE');authority.renew(lease.token,binding,{ttlMs:Math.max(1,Math.min(executionLeaseMs,task.deadlineAt-now()))})}
        catch(error){controller.abort(error)}
      },Math.max(10,Math.floor(executionLeaseMs/3)));renewal.unref()
      result=await authority.run(lease.token,binding,backend.capability,({signal})=>within(subject,signal,async()=>{
        executionSignal=signal
        const acceptance = task.planId && ['bot-turn-read', 'bot-turn-write'].includes(backend.id)
          ? journal.planAcceptance(task.ownerBotId, task.taskId) : []
        const run=()=>{
        // A delayed within/admission callback cannot dispatch after this
        // invocation has settled or after its authority was cancelled.
        if(backendClosed||backendStarted)fail('TASK_DISPATCH_CLOSED')
        signal.throwIfAborted()
        try{journal.beginDispatch(identity,task.ownerBotId,task.taskId,task.attemptId,now())}catch(error){decide('dispatch',false,{code:error?.code??'DISPATCH_REFUSED'});throw error}
        backendStarted=true;decide('dispatch',true)
        return backend.run({
        input:JSON.parse(canonicalTaskJson(task.input.input)),target:task.input.target,signal,binding,attemptNumber:task.attemptNumber,
        previous:task.attemptNumber>1?journal.get(task.ownerBotId,task.taskId).attempts.at(-2):null,
        legacyRunIds:task.legacyRunIds,
        operationId:task.operationId,targetHash:task.input.targetHash,
        ownerBotId:task.ownerBotId,
        ...(acceptance.length ? { acceptance } : {}),
        checkpoint:reference=>admission?admission.checkpoint(reference):journal.linkExecution(identity,task.ownerBotId,task.taskId,task.attemptId,reference,now()),
        beforeAdmission:()=>admission?journal.assertPreparing(identity,task.ownerBotId,task.taskId,task.attemptId,now()):journal.assertDispatch(identity,task.ownerBotId,task.taskId,task.attemptId,now()),
        beforeRequest:()=>journal.assertDispatch(identity,task.ownerBotId,task.taskId,task.attemptId,now()),
        })}
        const value=await (admission?withinTaskAdmission(admission,run):run())
        canonicalTaskJson(value)
        observedResult=value
        return value
      }),{signal:controller.signal})
      if(!result||!['succeeded','failed','cancelled','unknown','waiting-budget'].includes(result.outcome))fail('INVALID_TASK_BACKEND_RESULT')
      canonicalTaskJson(result)
      outcome=result.outcome
    } catch(error) {
      backendClosed=true
      outcome=controller.signal.aborted||['GRANT_CHANGED','SUBJECT_REVOKED','LEASE_EXPIRED','AUTHORITY_CLOSED'].includes(error.code)?'cancelled':'failed'
      const hasReference=!!journal.get(task.ownerBotId,task.taskId).executionRef
      if(observedResult?.outcome==='unknown'||!observedResult&&hasReference)outcome='unknown'
      result={code:error instanceof PolicyError?error.code:'TASK_BACKEND_FAILED',
        ...(error?.gate?{gate:error.gate}:{}),
        ...(error?.rule?{rule:error.rule}:{}),
        ...(!backendStarted&&!hasReference?{notStarted:true}:{}),
        ...(observedResult?.legacyRunId?{legacyRunId:observedResult.legacyRunId}:{}),
        ...(observedResult?.summary?{summary:observedResult.summary}:{})}
    } finally {backendClosed=true;clearTimeout(timer);clearInterval(renewal);if(lease)authority.release(lease.token)}
    if(!backendStarted)journal.closeDispatch(identity,task.ownerBotId,task.taskId,task.attemptId,now())
    if(admission&&!admission.committed()){
      let proven=false;try{proven=admission.notDispatched()}catch{}
      if(!proven)outcome='unknown'
      else if(['unknown','succeeded'].includes(outcome))outcome=controller.signal.aborted?'cancelled':'failed'
      result={...result,admissionCommitted:false,notDispatched:proven}
    }
    decide('settle',true,{outcome,carriedOut:backendStarted})
    result={...result,authorization:Object.freeze({gates:Object.freeze(gates),carriedOut:backendStarted})}
    try {journal.finish(identity,task.ownerBotId,task.taskId,task.attemptId,outcome,result,now())}
    catch(error) {if(error.code==='STALE_TASK_RUNNER')stopRunner('STALE_TASK_RUNNER',{taskId:task.taskId,attemptId:task.attemptId});else{stopRunner(error?.code??'TASK_FINISH_FAILED',{taskId:task.taskId,attemptId:task.attemptId});throw error}}
  }
  const pump=()=>{
    if(stopped||pumping)return
    pumping=true
    try {
      for(const item of journal.ready()) {
        if(active.size>=maxActive)break
        // A committed binding may allow several managed tasks per Bot. An
        // unconfigured Bot, or any answer outside the stored 1..32 range, keeps
        // the conservative single-task default instead of failing open.
        let running=0
        for(const entry of active.values())if(entry.owner===item.owner_bot)running++
        const allowed=concurrencyFor(item.owner_bot)
        if(running>=(Number.isSafeInteger(allowed)&&allowed>=1&&allowed<=32?allowed:1))continue
        let subject,backend
        try {
          if(journal.ownerBlocked(item.owner_bot))fail('TASK_RECONCILIATION_REQUIRED')
          subject=directory.forBot(item.owner_bot)
          backend=admit(subject,item.payload)
        }catch(error){
          journal.block(identity,item.owner_bot,item.id,error instanceof PolicyError?error.code:'TASK_POLICY_FAILED',now(),
            {gate:error?.gate,rule:error?.rule});continue
        }
        const task=journal.claim(identity,item.owner_bot,item.id,now(),{atomic:backend.atomicAdmission===true})
        if(!task)continue
        const controller=new AbortController()
        const work=execute(subject,task,backend,controller)
        active.set(task.taskId,{owner:item.owner_bot,controller,work})
        work.catch(()=>{}).finally(()=>{active.delete(task.taskId);schedule()})
      }
    }catch(error){stopRunner(error?.code??'TASK_PUMP_FAILED')}
    finally{pumping=false}
  }
  const schedule=()=>{
    if(stopped||scheduled)return
    scheduled=true
    queueMicrotask(()=>{scheduled=false;pump()})
  }
  const service=Object.freeze({
    start() {
      if(identity&&!stopped)fail('TASK_RUNNER_UNAVAILABLE')
      if(stopped){
        // A stopped runner is rebuilt, not resurrected: the previous lease is
        // released so `claimRunner` can hand out the next generation, and the
        // old work was already aborted by stopRunner.
        if(identity){try{journal.release(identity,now())}catch{}}
        identity=undefined;stopped=false
      }
      identity=journal.claimRunner(`runner-${randomUUID()}`,runnerTtlMs,now())
      journal.recover(identity,now())
      journal.expire(identity,now())
      lastRenewAt=now()
      heartbeat=setInterval(()=>{try{journal.renew(identity,runnerTtlMs,now());lastRenewAt=now();journal.expire(identity,now());schedule()}catch(error){stopRunner(error?.code??'TASK_RUNNER_RENEW_FAILED')}},Math.floor(runnerTtlMs/3))
      stopState=null
      heartbeat.unref();record('runner.started',{generation:identity.generation});schedule()
    },
    /**
     * Rebuild the runner after a stop. A lease this process cannot take — another
     * Host holds it — is reported, never thrown: the caller retries later, and
     * the reason the runner stopped is kept until it actually starts again.
     */
    restart({reason='TASK_RUNNER_RESTART_REQUESTED'}={}) {
      if(closing)return Object.freeze({accepted:false,reason:'TASK_SERVICE_CLOSING',code:'TASK_SERVICE_CLOSING'})
      if(!stopped)return Object.freeze({accepted:true,reason:'ALREADY_RUNNING',generation:identity?.generation??null})
      const previous=stopState
      try{
        service.start()
      }catch(error){
        stopped=true;stopState=previous
        return Object.freeze({accepted:false,code:error?.code??'TASK_RUNNER_UNAVAILABLE',reason,retryAfterMs:Math.max(250,Math.floor(runnerTtlMs/3))})
      }
      restarts++
      record('runner.restarted',{reason,restarts,generation:identity.generation,previous:previous?.code??null})
      return Object.freeze({accepted:true,reason,restarts,generation:identity.generation})
    },
    /** Read-only view for attention surfaces and the watchdog. */
    state() {
      return Object.freeze({
        running:!stopped&&!!identity,
        stopped:!!stopped,
        closed:!!closing,
        generation:identity?.generation??null,
        stopReason:stopState?.code??null,
        stoppedAt:stopState?.at??null,
        restarts,
        lastRenewAt,
        active:active.size,
        observations:observations.size,
        events:Object.freeze([...runnerEvents]),
      })
    },
    submit(subject,request) {
      writable();const id=owner(subject,'task/submit'),parsed=parseTaskSubmit(request)
      const backend=registry.get(parsed.backend)
      if(!backend)fail('TASK_BACKEND_UNAVAILABLE')
      const input=backend.parse(parsed.input),descriptor=resolvedTarget(backend,subject,input)
      const payload={backend:backend.id,input:JSON.parse(canonicalTaskJson(input)),target:descriptor,targetHash:taskHash(descriptor)}
      admit(subject,payload)
      const task=journal.submit(identity,id,parsed.requestKey,taskHash({kind:'submit',payload}),payload,now()+taskTtlMs,now())
      schedule();return task
    },
    submitPlan(subject,request,caller={}){
      writable();const id=owner(subject,'task/submit'),value=JSON.parse(canonicalTaskJson(request))
      if(!value||Object.keys(value).some(key=>!['requestKey','plan'].includes(key)))fail('INVALID_TASK_REQUEST')
      taskRef(value.requestKey)
      const plan=parseTaskPlan(value.plan)
      if(plan.origin.botId!==id)fail('TASK_PLAN_ORIGIN_MISMATCH')
      if(caller.sessionId!==undefined){
        if(plan.origin.sessionId!==null&&plan.origin.sessionId!==caller.sessionId)fail('TASK_PLAN_ORIGIN_MISMATCH')
        plan.origin.sessionId=taskRef(caller.sessionId)
      }
      // A trusted owner replay is a lookup of the original canonical command,
      // not a new dispatch. Its old Session may be detached or archived.
      if(caller.owner===true){const previous=journal.replayPlan(identity,id,value.requestKey,plan,now());if(previous)return previous}
      if(caller.owner!==true&&plan.origin.sessionId!==null&&directory.forSession(plan.origin.sessionId)!==subject)fail('TASK_PLAN_ORIGIN_MISMATCH')
      const allowed=planTargetsFor(subject,plan,caller)
      validateTaskPlan(plan,{knownBots:allowed})
      const payloads=plan.packages.map(item=>{
        let targetSubject
        try{targetSubject=directory.forBot(item.targetBotId)}catch{fail('TASK_PLAN_TARGET_UNKNOWN')}
        authority.assertTool(targetSubject,'task/submit')
        const backend=item.execution?registry.get(item.execution.backend):[...registry.values()].find(value=>value.effect===item.effectClass&&!value.requiresExecutionInput)
        if(!backend)fail('EXECUTION_FACADE_REQUIRED')
        if(backend.effect!==item.effectClass)fail('TASK_PLAN_EFFECT_MISMATCH')
        const input=backend.parse(item.execution?item.execution.input:{task:item.objective}),descriptor=resolvedTarget(backend,targetSubject,input)
        const payload={backend:backend.id,input:JSON.parse(canonicalTaskJson(input)),target:descriptor,targetHash:taskHash(descriptor)}
        admit(targetSubject,payload)
        return{id:item.id,payload}
      })
      const result=journal.submitPlan(identity,id,value.requestKey,plan,now(),{payloads,deadline:now()+taskTtlMs})
      schedule();return result
    },
    getPlan(subject,request){return journal.getPlan(owner(subject,'task/read'),planReference(request))},
    listPlans(subject){return journal.listPlans(owner(subject,'task/read'))},
    cancelPlan(subject,request){
      writable();const id=owner(subject,'task/cancel'),plan=journal.cancelPlan(identity,id,planReference(request),now())
      for(const taskId of plan.cancelledTaskIds)active.get(taskId)?.controller.abort(new PolicyError('TASK_CANCEL_REQUESTED'))
      schedule();return plan
    },
    get(subject,request) {const id=owner(subject,'task/read');return journal.get(id,parseTaskReference(request).taskId)},
    getLegacy(subject,runId) {return journal.fromLegacy(owner(subject,'task/read'),taskRef(runId))},
    cancel(subject,request) {
      writable();const id=owner(subject,'task/cancel'),taskId=parseTaskReference(request).taskId
      const task=journal.cancel(identity,id,taskId,now())
      for(const cancelled of task.cancelledTaskIds??[taskId])active.get(cancelled)?.controller.abort(new PolicyError('TASK_CANCEL_REQUESTED'))
      schedule()
      return task
    },
    retry(subject,request) {
      writable();const id=owner(subject,'task/retry'),parsed=parseTaskRetry(request),previous=journal.get(id,parsed.taskId)
      admit(subject,previous.input,true)
      const task=journal.retry(identity,id,parsed.taskId,parsed.requestKey,taskHash({kind:'retry',taskId:parsed.taskId}),now())
      schedule();return task
    },
    retryLegacy(subject,request) {
      const parsed=parseLegacyTaskRetry(request),id=owner(subject,'task/retry')
      const previous=journal.fromLegacy(id,parsed.runId)
      return service.retry(subject,{taskId:previous.taskId,requestKey:parsed.requestKey})
    },
    async reconcile(subject,request) {
      writable();const id=owner(subject,'task/reconcile'),parsed=parseTaskReconcile(request)
      const hash=taskHash({kind:'reconcile',taskId:parsed.taskId})
      const replay=journal.reconciliationReplay(identity,id,parsed.taskId,parsed.requestKey,hash,now())
      if(replay)return replay
      const task=journal.get(id,parsed.taskId),backend=registry.get(task.input.backend)
      if(task.state!=='needs-reconciliation')fail('TASK_RECONCILE_NOT_ALLOWED')
      if(!backend||typeof backend.reconcile!=='function'||!backend.reconcileCapability)fail('TASK_RECONCILER_UNAVAILABLE')
      const observeAllowed=backend.canObserve?backend.canObserve(subject,task.input.target,task.input.input):taskHash(target(backend))===task.input.targetHash
      if(!observeAllowed)fail('TASK_RECONCILER_UNAVAILABLE')
      authority.assertTool(subject,backend.reconcileCapability)
      const existing=observations.get(task.taskId)
      if(existing){if(existing.key!==parsed.requestKey)fail('TASK_RECONCILIATION_BUSY');return existing.work}
      if(observations.size>=4)fail('TASK_RECONCILIATION_BUSY')
      const controller=new AbortController()
      const work=(async()=>{
        const binding={taskId:task.taskId,attemptId:task.attemptId,machineId:task.input.target.machineId,workspaceId:task.input.target.workspaceId,location:task.input.target.location}
        let lease
        try{
          lease=authority.issue(subject,{binding,tools:['task/reconcile',backend.reconcileCapability],ttlMs:5000})
          const snapshot={taskId:task.taskId,attemptId:task.attemptId,operationId:task.operationId,input:{targetHash:task.input.targetHash}}
          const verdict=await authority.run(lease.token,binding,backend.reconcileCapability,({signal})=>backend.reconcile({task:snapshot,reference:task.executionRef,signal,ownerBotId:id}),{signal:controller.signal})
          canonicalTaskJson(verdict)
          const result=journal.reconcile(identity,id,task.taskId,task.attemptId,parsed.requestKey,hash,verdict,now());schedule();return result
        }finally{if(lease)authority.release(lease.token);observations.delete(task.taskId)}
      })()
      observations.set(task.taskId,{key:parsed.requestKey,controller,work})
      return work
    },
    async close() {
      if(closing)return closing
      stopped=true;clearInterval(heartbeat);heartbeat=undefined
      stopState??=Object.freeze({code:'TASK_HOST_STOPPED',at:now(),generation:identity?.generation??null})
      for(const entry of active.values())entry.controller.abort(new PolicyError('TASK_HOST_STOPPED'))
      for(const entry of observations.values())entry.controller.abort(new PolicyError('TASK_HOST_STOPPED'))
      closing=(async()=>{await Promise.allSettled([...active.values(),...observations.values()].map(entry=>entry.work));if(identity){try{journal.release(identity,now())}catch{}}journal.close()})()
      return closing
    },
  })
  return service
}
