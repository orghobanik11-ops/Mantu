'use client';
import { useEffect, useRef, useState } from 'react';
import { AuthGate } from '@/components/auth-gate';
import { getApiToken, signOutFromMantu } from '@/lib/auth-client';
import { Activity, ArrowUp, AudioLines, Bot, ChevronDown, FileText, FolderKanban, Globe2, LayoutDashboard, Menu, Mic, Moon, Paperclip, Plus, Search, Send, Settings2, Sparkles, Sun, X, Workflow, WandSparkles, Github, Archive, ShieldCheck, MoreHorizontal, BrainCircuit } from 'lucide-react';

const quick = [{icon:WandSparkles,title:'Create something',desc:'Build an app, website or workflow'},{icon:Globe2,title:'Deep research',desc:'Explore a topic and verify sources'},{icon:FolderKanban,title:'Work on a project',desc:'Continue where you left off'},{icon:Workflow,title:'Plan a task',desc:'Break a goal into clear steps'}];

function MantuChat({user}:{user:{id:string;name?:string|null;email?:string|null}}){
 const fileInputRef=useRef<HTMLInputElement>(null),[files,setFiles]=useState<{id:string;file_name:string;mime_type:string|null;size_bytes:number;status:string;created_at:string}[]>([]),[showFiles,setShowFiles]=useState(false),[uploadingFile,setUploadingFile]=useState(false),[fileError,setFileError]=useState<string|null>(null);
 const [theme,setTheme]=useState<'dark'|'light'>('dark'),[prompt,setPrompt]=useState(''),[messages,setMessages]=useState<{role:'user'|'assistant';content:string}[]>([]),[activity,setActivity]=useState(true),[sidebar,setSidebar]=useState(true),[modelOpen,setModelOpen]=useState(false),[model,setModel]=useState('Auto · Mantu Router'),[toast,setToast]=useState(false),[accountOpen,setAccountOpen]=useState(false),[authActionError,setAuthActionError]=useState<string|null>(null),[authActionPending,setAuthActionPending]=useState(false),[conversationId,setConversationId]=useState<string|null>(null),[sending,setSending]=useState(false),[chats,setChats]=useState<{id:string;title:string}[]>([]),[workflows,setWorkflows]=useState<{id:string;title:string;status:string;task_count:number;completed_tasks:number;conversation_id:string;tokens_used?:number;max_total_tokens?:number;deadline_at?:string|null;result?:{review_decision?:string|null;review_concerns?:string[];unverified_claims?:string[];evidence_sources?:{role:string;task_name:string}[]};tasks?:{id:string;task_name:string;agent_type:string|null;status:string;retry_count:number;error_report:string|null;depends_on:string[]}[]}[]>([]),[approvals,setApprovals]=useState<{id:string;tool_id:string;risk:string;action_summary:string;action_payload?:Record<string,unknown>;status:string;expires_at:string;created_at:string}[]>([]),[deadLetters,setDeadLetters]=useState<{task_id:string;workflow_run_id:string;agent_role:string;task_name:string;failure_reason:string|null;retry_count:number;max_attempts:number;failed_at:string|null;prompt_excerpt:string;output_excerpt:string;retryable:boolean;manual_retry_count:number}[]>([]),[deadLetterBusyId,setDeadLetterBusyId]=useState<string|null>(null),[deadLetterError,setDeadLetterError]=useState<string|null>(null),[workflowEvents,setWorkflowEvents]=useState<{id:string;task_id:string|null;event_type:string;message:string;payload:Record<string,unknown>;created_at:string}[]>([]),[approvalBusyId,setApprovalBusyId]=useState<string|null>(null),[approvalError,setApprovalError]=useState<string|null>(null),[activeTaskId,setActiveTaskId]=useState<string|null>(null),[providerCheck,setProviderCheck]=useState<any>(null),[checkingProviders,setCheckingProviders]=useState(false),[showMemories,setShowMemories]=useState(false),[showSettings,setShowSettings]=useState(false),[chatQuery,setChatQuery]=useState(''),[memories,setMemories]=useState<{id:string;category:string;content:string;source:string;importance:number;created_at:string}[]>([]),[memoryDraft,setMemoryDraft]=useState(''),[memoryCategory,setMemoryCategory]=useState('general'),[editingMemoryId,setEditingMemoryId]=useState<string|null>(null),[memoryError,setMemoryError]=useState<string|null>(null),[savingMemory,setSavingMemory]=useState(false);
 useEffect(()=>{refreshChats();refreshWorkflows();refreshApprovals();refreshDeadLetters();refreshFiles();refreshMemories();},[]);
 async function refreshChats(){
  try{const token=await getApiToken();if(!token)return;
   const response=await fetch('/api/chat',{headers:{authorization:`Bearer ${token}`},cache:'no-store'});
   if(response.ok){const data:any=await response.json();setChats(data.conversations??[]);}
  }catch{}
 }
 async function refreshWorkflows(){
  try{const token=await getApiToken();if(!token)return;
   const response=await fetch('/api/workflows',{headers:{authorization:`Bearer ${token}`},cache:'no-store'});
   if(response.ok){const data:any=await response.json();const next=data.workflows??[];setWorkflows(next);const active=next.find((item:any)=>item.status==='running'||item.status==='queued')??next[0];if(active?.id)await refreshWorkflowEvents(active.id);else setWorkflowEvents([]);}
  }catch{}
 }
 async function refreshWorkflowEvents(workflowId?:string){
  const target=workflowId??(workflows.find(item=>item.status==='running'||item.status==='queued')??workflows[0])?.id;
  if(!target){setWorkflowEvents([]);return;}
  try{const token=await getApiToken();if(!token)return;
   const response=await fetch('/api/workflows/'+target+'/events',{headers:{authorization:'Bearer '+token},cache:'no-store'});
   if(response.ok){const data:any=await response.json();setWorkflowEvents(data.events??[]);}
  }catch{}
 }

 async function refreshApprovals(){
  try{const token=await getApiToken();if(!token)return;
   const response=await fetch('/api/approvals',{headers:{authorization:'Bearer '+token},cache:'no-store'});
   if(response.ok){const data:any=await response.json();setApprovals(data.approvals??[]);}
  }catch{}
 }
 async function refreshDeadLetters(){
  try{const token=await getApiToken();if(!token)return;
   const response=await fetch('/api/dead-letters',{headers:{authorization:'Bearer '+token},cache:'no-store'});
   if(response.ok){const data:any=await response.json();setDeadLetters(data.dead_letters??[]);}
  }catch{}
 }
 async function retryDeadLetter(id:string){
  const item=deadLetters.find(entry=>entry.task_id===id);if(!item||!item.retryable||deadLetterBusyId)return;
  if(!window.confirm('Retry this failed workflow? All failed/cancelled tasks in the workflow will be re-queued, subject to the remaining deadline and token budget.'))return;
  setDeadLetterBusyId(id);setDeadLetterError(null);
  try{const token=await getApiToken();if(!token)throw new Error('Your session expired. Please sign in again.');
   const response=await fetch('/api/dead-letters/'+id+'/retry',{method:'POST',headers:{authorization:'Bearer '+token},cache:'no-store'});
   const data:any=await response.json();if(!response.ok)throw new Error(data.detail||data.error||'Could not retry workflow');
   await refreshDeadLetters();await refreshWorkflows();
  }catch(error){setDeadLetterError(error instanceof Error?error.message:'Could not retry workflow');}
  finally{setDeadLetterBusyId(null);}
 }
 async function decideApproval(id:string,decision:'approved'|'rejected'){
  const approval=approvals.find(item=>item.id===id);if(!approval||approvalBusyId)return;
  if(decision==='approved'&&!window.confirm('Approve this exact action?\n\n'+approval.tool_id+'\n'+approval.action_summary+'\n\nThis approval is bound to the recorded action digest.'))return;
  setApprovalBusyId(id);setApprovalError(null);
  try{const token=await getApiToken();if(!token)throw new Error('Your session expired. Please sign in again.');
   const response=await fetch('/api/approvals/'+id+'/decision',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+token},body:JSON.stringify({decision}),cache:'no-store'});
   const data:any=await response.json();if(!response.ok)throw new Error(data.detail||data.error||data.status||'Could not record approval decision');
   await refreshApprovals();await refreshDeadLetters();await refreshWorkflows();
  }catch(error){setApprovalError(error instanceof Error?error.message:'Could not record approval decision');}
  finally{setApprovalBusyId(null);}
 }
 async function cancelWorkflow(id:string){
  if(!window.confirm('Cancel this background workflow? Completed work will be kept, and pending tasks will stop.'))return;
  try{
   const token=await getApiToken();if(!token)throw new Error('Your session expired. Please sign in again.');
   const response=await fetch(`/api/workflows/${id}/cancel`,{method:'POST',headers:{authorization:`Bearer ${token}`},cache:'no-store'});
   const data:any=await response.json();if(!response.ok)throw new Error(data.detail||data.error||'Could not cancel workflow');
   await refreshWorkflows();await refreshDeadLetters();setActiveTaskId(null);
  }catch(error){window.alert(error instanceof Error?error.message:'Could not cancel workflow');}
 }
 async function refreshMemories(){
  try{const token=await getApiToken();if(!token)return;
   const response=await fetch('/api/memories',{headers:{authorization:`Bearer ${token}`},cache:'no-store'});
   if(response.ok){const data:any=await response.json();setMemories(data.memories??[]);}
  }catch{}
 }
 async function saveMemory(){
  const content=memoryDraft.trim();if(!content||savingMemory)return;
  setSavingMemory(true);setMemoryError(null);
  try{const token=await getApiToken();if(!token)throw new Error('Your session expired. Please sign in again.');
   const response=await fetch(editingMemoryId?`/api/memories/${editingMemoryId}`:'/api/memories',{method:editingMemoryId?'PATCH':'POST',headers:{'content-type':'application/json',authorization:`Bearer ${token}`},body:JSON.stringify({content,category:memoryCategory,source:'user',importance:0.7})});
   const data:any=await response.json();if(!response.ok)throw new Error(data.detail||data.error||'Could not save memory');
   setMemoryDraft('');setEditingMemoryId(null);setMemoryCategory('general');await refreshMemories();
  }catch(error){setMemoryError(error instanceof Error?error.message:'Could not save memory');}
  finally{setSavingMemory(false);}
 }
 async function deleteMemory(id:string){
  if(!window.confirm('Delete this saved memory?'))return;
  setMemoryError(null);
  try{const token=await getApiToken();if(!token)throw new Error('Your session expired. Please sign in again.');
   const response=await fetch(`/api/memories/${id}`,{method:'DELETE',headers:{authorization:`Bearer ${token}`},cache:'no-store'});
   const data:any=await response.json();if(!response.ok)throw new Error(data.detail||data.error||'Could not delete memory');
   setMemories(items=>items.filter(memory=>memory.id!==id));if(editingMemoryId===id){setEditingMemoryId(null);setMemoryDraft('');setMemoryCategory('general');}
  }catch(error){setMemoryError(error instanceof Error?error.message:'Could not delete memory');}
 }
 async function refreshFiles(){
  try{const token=await getApiToken();if(!token)return;
   const response=await fetch('/api/files',{headers:{authorization:`Bearer ${token}`},cache:'no-store'});
   if(response.ok){const data:any=await response.json();setFiles(data.files??[]);}
  }catch{}
 }
 async function uploadSelectedFile(event:any){
  const file=event.target.files?.[0] as File|undefined;
  event.target.value='';
  if(!file)return;
  if(file.size>25*1024*1024){setFileError('File exceeds the 25 MB upload limit.');return;}
  setUploadingFile(true);setFileError(null);
  try{
   const token=await getApiToken();
   if(!token)throw new Error('Your session expired. Please sign in again.');
   const form=new FormData();form.append('file',file);
   const response=await fetch('/api/files',{method:'POST',headers:{authorization:`Bearer ${token}`},body:form});
   const data:any=await response.json();if(!response.ok)throw new Error(data.error||'File upload failed');
   await refreshFiles();setShowFiles(true);
  }catch(error){setFileError(error instanceof Error?error.message:'File upload failed');}
  finally{setUploadingFile(false);}
 }
 async function downloadFile(id:string){
  try{
   const token=await getApiToken();if(!token)throw new Error('Please sign in again.');
   const response=await fetch(`/api/files/${id}/download`,{headers:{authorization:`Bearer ${token}`},cache:'no-store'});
   const data:any=await response.json();if(!response.ok)throw new Error(data.error||'Download failed');
   const link=document.createElement('a');link.href=data.download_url;link.download=data.file?.file_name||'download';link.rel='noopener';document.body.appendChild(link);link.click();link.remove();
  }catch(error){setFileError(error instanceof Error?error.message:'Download failed');}
 }
 async function deleteFile(id:string){
  try{
   const token=await getApiToken();if(!token)throw new Error('Please sign in again.');
   const response=await fetch(`/api/files/${id}`,{method:'DELETE',headers:{authorization:`Bearer ${token}`},cache:'no-store'});
   if(!response.ok)throw new Error('Could not delete file');
   setFiles(items=>items.filter(file=>file.id!==id));
  }catch(error){setFileError(error instanceof Error?error.message:'Delete failed');}
 }
 useEffect(()=>{
  if(!activeTaskId)return;
  const timer=window.setInterval(async()=>{
   try{
    const token=await getApiToken();if(!token)return;
    const response=await fetch(`/api/tasks/${activeTaskId}`,{headers:{authorization:`Bearer ${token}`},cache:'no-store'});
    if(!response.ok)return;
    const data:any=await response.json();const task=data.task;refreshWorkflows();
    if(task?.task_status==='completed'||task?.task_status==='failed'){
     setActiveTaskId(null);refreshWorkflows();if(task.task_status==='failed')refreshDeadLetters();
     if(task.conversation_id)openConversation(task.conversation_id);
    }
   }catch{}
  },4000);
  return ()=>window.clearInterval(timer);
 },[activeTaskId]);
 async function verifyProviders(){
  if(checkingProviders)return;
  setCheckingProviders(true);
  try{
   const token=await getApiToken();
   if(!token)throw new Error('Your session expired. Please sign in again.');
   const response=await fetch('/api/providers/verify',{method:'POST',headers:{authorization:`Bearer ${token}`},cache:'no-store'});
   const data:any=await response.json();if(!response.ok)throw new Error(data.detail||data.error||'Provider verification failed');
   setProviderCheck(data);
  }catch(error){setProviderCheck({error:error instanceof Error?error.message:'Provider verification failed'});}
  finally{setCheckingProviders(false);}
 }
 async function startTask(value=prompt){
  const v=value.trim();if(!v||sending)return;
  setPrompt('');setSending(true);setMessages(p=>[...p,{role:'user',content:v},{role:'assistant',content:'Adding this to the background task queue…'}]);
  try{
   const token=await getApiToken();
   if(!token)throw new Error('Your session expired. Please sign in again.');
   const response=await fetch('/api/tasks',{method:'POST',headers:{'content-type':'application/json',authorization:`Bearer ${token}`},body:JSON.stringify({prompt:v,conversation_id:conversationId??undefined,priority:'normal'})});
   const data:any=await response.json();if(!response.ok)throw new Error(data.detail||data.error||'Could not queue task');
   setConversationId(data.conversation_id);setActiveTaskId(data.task_id);
   setMessages(p=>[...p.slice(0,-1),{role:'assistant',content:`Task queued successfully. Workflow: ${data.workflow_run_id}. I’ll update this conversation when it finishes.`}]);
   refreshChats();refreshWorkflows();
  }catch(error){setMessages(p=>[...p.slice(0,-1),{role:'assistant',content:`Could not start background task: ${error instanceof Error?error.message:'Unknown error'}`}]);}
  finally{setSending(false);}
 }
 async function openConversation(id:string){
  try{const token=await getApiToken();if(!token)return;
   const response=await fetch(`/api/conversations/${id}/messages`,{headers:{authorization:`Bearer ${token}`},cache:'no-store'});
   const data:any=await response.json();if(!response.ok)throw new Error(data.error??'Could not load conversation');
   setConversationId(id);setMessages((data.messages??[]).filter((m:any)=>m.role==='user'||m.role==='assistant').map((m:any)=>({role:m.role,content:m.content})));
  }catch(error){setToast(true);}
 }
 async function send(value=prompt){
 const v=value.trim();if(!v||sending)return;
 setPrompt('');setSending(true);setMessages(p=>[...p,{role:'user',content:v}]);
 try{
  const token=await getApiToken();
  if(!token)throw new Error('Your session expired. Please sign in again.');
  const provider=model==='Gemini'?'gemini':model.startsWith('Grok')?'xai':model==='OpenRouter'?'openrouter':undefined;
  const response=await fetch('/api/chat',{method:'POST',headers:{'content-type':'application/json',authorization:`Bearer ${token}`},body:JSON.stringify({message:v,conversation_id:conversationId??undefined,provider})});
  const raw=await response.text();
  let data:any=null;
  try{data=raw?JSON.parse(raw):null;}catch{data={detail:raw.slice(0,500)||'The server returned an empty or invalid response.'};}
  if(!response.ok)throw new Error(data?.detail||data?.error||data?.message||`The AI request failed (HTTP ${response.status}).`);
  if(!data||typeof data!=='object'||!data.message?.content)throw new Error('The AI service returned an unexpected response. Please retry.');
  setConversationId(data.conversation_id);
  setMessages(p=>[...p,{role:'assistant',content:data.message.content}]);refreshChats();
 }catch(error){setMessages(p=>[...p,{role:'assistant',content:`I could not complete that request: ${error instanceof Error?error.message:'Unknown error'}`}]);}
 finally{setSending(false);}
}
 async function signOut(){
  if(authActionPending)return;
  setAuthActionPending(true);
  setAuthActionError(null);
  try{
   await signOutFromMantu();
   window.location.replace(window.location.pathname);
  }catch(error){setAuthActionError(error instanceof Error?error.message:'Could not sign out. Please retry.');}
  finally{setAuthActionPending(false);}
 }
 const activeWorkflow=workflows.find(w=>w.status==='running'||w.status==='queued')??workflows[0];
 return <main className={'app-shell '+(theme==='dark'?'theme-dark':'theme-light')}><div className="ambient ambient-one"/><div className="ambient ambient-two"/>
 <header className="topbar"><div className="brand-area"><button className="icon-button mobile-menu" onClick={()=>setSidebar(!sidebar)} aria-label="Toggle sidebar"><Menu size={18}/></button><div className="brand-mark"><AudioLines size={19}/></div><span className="brand-name">mantu</span><span className="brand-badge">PERSONAL AI OS</span></div>
 <div className="topbar-center"><button className="model-picker" onClick={()=>setModelOpen(!modelOpen)}><span className="status-dot"/>{model}<ChevronDown size={14}/></button>{modelOpen&&<div className="model-menu">{['Auto · Mantu Router','Gemini','Grok · API opt-in required','OpenRouter'].map(m=><button key={m} onClick={()=>{setModel(m);setModelOpen(false)}}>{m}</button>)}</div>}</div>
 <div className="topbar-actions"><button className="icon-button" aria-label="Settings" onClick={()=>setShowSettings(true)}><Settings2 size={17}/></button><div style={{position:'relative'}}><button className="avatar" title="Account menu" aria-label="Open account menu" aria-expanded={accountOpen} onClick={()=>{setAccountOpen(v=>!v);setAuthActionError(null);}}>{(user.name??user.email??"M").slice(0,1).toUpperCase()}</button>{accountOpen&&<div role="menu" style={{position:'absolute',right:0,top:'calc(100% + 10px)',zIndex:100,minWidth:220,padding:12,border:'1px solid var(--border, #292638)',borderRadius:12,background:'var(--panel, #11111b)',boxShadow:'0 12px 36px #0008'}}><div style={{fontSize:12,opacity:.7,marginBottom:4}}>Signed in as</div><div style={{fontSize:13,overflowWrap:'anywhere',marginBottom:12}}>{user.email??user.name??'Personal account'}</div><button role="menuitem" onClick={signOut} disabled={authActionPending} style={{width:'100%',padding:'9px 10px',borderRadius:8,textAlign:'left',background:'#34213a',color:'white',border:0,cursor:authActionPending?'wait':'pointer',opacity:authActionPending ? 0.7 : 1}}>{authActionPending?'Signing out…':'Sign out'}</button>{authActionError&&<div role="alert" style={{fontSize:12,color:'#ff9b9b',marginTop:9}}>{authActionError}</div>}</div>}</div></div></header>
 <div className="workspace">{sidebar&&<aside className="sidebar"><button className="new-chat" onClick={()=>{setMessages([]);setConversationId(null)}}><Plus size={16}/> New chat <span>⌘ K</span></button><div className="side-search"><Search size={15}/><input placeholder="Search conversations" value={chatQuery} onChange={e=>setChatQuery(e.target.value)}/><kbd>⌘ F</kbd></div><div className="nav-group-label">WORKSPACE</div><nav className="main-nav">{[['Chat',Bot],['Dashboard',LayoutDashboard],['Projects',FolderKanban],['Research',Globe2],['Files',FileText],['Memory',BrainCircuit],['Agents',Activity],['Learning Master',BrainCircuit]].map(([label,Icon]:any)=><button key={label} onClick={()=>{if(label==='Learning Master')window.location.href='/learning';if(label==='Memory'){refreshMemories();setShowMemories(true);}if(label==='Files'){refreshFiles();setShowFiles(true);}}} className={'nav-item '+(label==='Chat'?'selected':'')}><Icon size={16}/>{label}</button>)}</nav><div className="nav-group-label recent-label">RECENT CHATS <MoreHorizontal size={14}/></div><div className="chat-list">{chats.filter(c=>c.title.toLowerCase().includes(chatQuery.trim().toLowerCase())).map(c=><button key={c.id} className="history-item" onClick={()=>openConversation(c.id)}><span className="history-dot"/>{c.title}</button>)}</div><div className="sidebar-bottom"><button className="nav-item"><Github size={16}/> Integrations</button><button className="nav-item"><Archive size={16}/> Skills library</button><div className="profile-card"><div className="profile-avatar">M</div><div><strong>My workspace</strong><small>Personal account</small></div><MoreHorizontal size={17}/></div></div></aside>}
 <section className="main-content"><div className="content-toolbar"><div className="crumb"><span>Chat</span><span className="crumb-muted">/ Personal workspace</span></div><div className="toolbar-right"><span className="secure-label"><ShieldCheck size={13}/> Private workspace</span><button className="activity-toggle" onClick={()=>setActivity(!activity)}><Activity size={15}/> Activity</button></div></div>
 <div className="chat-scroll"><div className="chat-column">{messages.length===0&&<div className="welcome-block"><div className="orb-wrap"><div className="orb-core"><div className="orb-shine"/></div><div className="orb-ring ring-a"/><div className="orb-ring ring-b"/><div className="orb-spark spark-a"/><div className="orb-spark spark-b"/></div><div className="eyebrow"><span className="eyebrow-line"/> YOUR AI, YOUR WORKSPACE <span className="eyebrow-line"/></div><h1>What can we <span>create</span><br/>together?</h1><p className="welcome-copy">Think out loud. Make a plan. Build something extraordinary.<br/>Mantu is here to help you move from idea to done.</p><div className="quick-grid">{quick.map(({icon:Icon,title,desc})=><button className="quick-card" key={title} onClick={()=>send(title)}><span className="quick-icon"><Icon size={17}/></span><span className="quick-title">{title}</span><span className="quick-desc">{desc}</span><ArrowUp size={14} className="quick-arrow"/></button>)}</div></div>}
 <div className="messages-list">{sending&&<div className="message-row assistant"><div className="message-label"><span className="mini-brand"><AudioLines size={12}/></span> MANTU</div><div className="message-content">Thinking…</div></div>}{messages.map((m,i)=><div className={'message-row '+m.role} key={i}><div className="message-label">{m.role==='user'?'YOU':<><span className="mini-brand"><AudioLines size={12}/></span> MANTU</>}</div><div className="message-content">{m.content}</div></div>)}</div></div></div>
 <div className="composer-wrap"><input ref={fileInputRef} type="file" hidden onChange={uploadSelectedFile}/><div className="composer"><textarea value={prompt} onChange={e=>setPrompt(e.target.value)} onKeyDown={e=>{if(e.key==='Enter'&&!e.shiftKey){e.preventDefault();send()}}} placeholder="Message Mantu..." rows={1}/><div className="composer-footer"><div className="composer-tools"><button className="composer-icon" type="button" aria-label="Upload file to library" onClick={()=>fileInputRef.current?.click()} disabled={uploadingFile}><Paperclip size={17}/></button><button className="tool-chip" type="button" onClick={()=>{refreshFiles();setShowFiles(true)}}><FileText size={13}/> Files</button><button className="tool-chip"><Sparkles size={13}/> Tools <ChevronDown size={12}/></button><button className="tool-chip">Web search</button><button className="tool-chip" onClick={()=>startTask()} disabled={!prompt.trim()||sending}>Run in background</button></div><div className="composer-submit"><button className="mic-button" aria-label="Voice input"><Mic size={17}/></button><button className="send-button" onClick={()=>send()} disabled={!prompt.trim()||sending} aria-label="Send message"><Send size={16}/></button></div></div></div><div className="composer-note">{uploadingFile?"Uploading file…":fileError||"Mantu can make mistakes. Verify important information."}</div></div></section>
 {activity&&<aside className="activity-panel"><div className="panel-heading"><div><span className="panel-kicker">LIVE WORKSPACE</span><h3>Agent activity</h3></div><div className="panel-actions"><button className="verify-keys" onClick={verifyProviders} disabled={checkingProviders}>{checkingProviders?"Checking…":"Verify keys"}</button><button className="icon-button small" onClick={()=>setActivity(false)}><X size={15}/></button></div></div><div className="activity-status"><span className="pulse-dot"/> System ready <span className="status-divider"/> {workflows.filter(w=>w.status==='queued'||w.status==='running').length} active tasks</div>{providerCheck&&<div className="provider-checks">{providerCheck.error?<span className="provider-error">{providerCheck.error}</span>:<><div className="provider-summary">{providerCheck.provider_key_counts?.total??0} keys · {providerCheck.key_checks?.filter((x:any)=>x.status==='valid').length??0} valid · {providerCheck.provider_key_counts?.active_total??0} active</div>{providerCheck.provider_key_counts?.xai_enabled===false&&<div className="provider-note">Grok keys are configured; automatic xAI API calls are paused until free API credit is confirmed</div>}{providerCheck.provider_key_counts?.xai_enabled===false&&<div className="provider-warning">Grok API calls are disabled by the billing guard; the five Grok keys can still be checked without generation requests.</div>}{providerCheck.key_checks?.map((x:any)=><div className="provider-key-row" key={x.key_name}><span>{x.key_name}</span><span className={"key-status "+x.status.replaceAll("_","-")}>{x.status.replaceAll("_"," ")}</span></div>)}</>}</div>}{approvals.some(item=>item.status==='pending')&&<div className="approval-panel"><div className="task-preview-top"><span>APPROVAL REQUESTS</span><span className="live-tag">{approvals.filter(item=>item.status==='pending').length} PENDING</span></div>{approvalError&&<div className="file-error">{approvalError}</div>}{approvals.filter(item=>item.status==='pending').map(item=><div className="workflow-row approval-row" key={item.id}><strong>{item.tool_id} · {item.risk} risk</strong><span>{item.action_summary}</span>{item.action_payload&&<details className="approval-details"><summary>Review exact action payload</summary><pre>{JSON.stringify(item.action_payload,null,2)}</pre></details>}<small>Expires {new Date(item.expires_at).toLocaleString()}</small><div className="approval-actions"><button className="file-action" disabled={approvalBusyId===item.id} onClick={()=>void decideApproval(item.id,'approved')}>{approvalBusyId===item.id?'Saving…':'Approve'}</button><button className="file-action danger" disabled={approvalBusyId===item.id} onClick={()=>void decideApproval(item.id,'rejected')}>Reject</button></div></div>)}</div>}{deadLetters.length>0&&<div className="approval-panel"><div className="task-preview-top"><span>DEAD-LETTER QUEUE</span><span className="live-tag">{deadLetters.length} FAILED</span></div>{deadLetterError&&<div className="file-error">{deadLetterError}</div>}{deadLetters.slice(0,5).map(item=><div className="workflow-row approval-row" key={item.task_id}><strong>{item.agent_role.replaceAll('_',' ')} · {item.task_name}</strong><span>{item.failure_reason||'Task failed after bounded retries'}</span>{item.prompt_excerpt&&<small>{item.prompt_excerpt}</small>}<small>Attempts {item.retry_count}/{item.max_attempts} · manual retries {item.manual_retry_count}/2</small><div className="approval-actions"><button className="file-action" disabled={!item.retryable||deadLetterBusyId===item.task_id} onClick={()=>void retryDeadLetter(item.task_id)}>{deadLetterBusyId===item.task_id?'Retrying…':item.retryable?'Retry workflow':'Not retryable'}</button></div></div>)}<div className="approval-actions"><button className="file-action" onClick={()=>void refreshDeadLetters()}>Refresh dead letters</button></div></div>}{workflows.length===0?<div className="activity-empty"><div className="empty-orb"><AudioLines size={18}/></div><strong>All clear for now</strong><p>Background tasks and progress will appear here.</p></div>:<div className="workflow-list">{workflows.slice(0,4).map(w=><div className="workflow-row" key={w.id}><strong>{w.title}</strong><span>{w.status} · {w.completed_tasks}/{w.task_count} steps</span><small>{w.tokens_used??0}/{w.max_total_tokens??0} tokens · deadline {w.deadline_at?new Date(w.deadline_at).toLocaleTimeString():'—'}</small>{w.result?.review_decision&&<small>Reviewer: {w.result.review_decision} · {w.result.review_concerns?.length??0} concerns · {w.result.unverified_claims?.length??0} unverified claims</small>}{(w.result?.review_concerns?.length ?? 0)>0&&<small>Concerns: {w.result?.review_concerns?.slice(0,2).join(' · ')}</small>}{(w.result?.unverified_claims?.length ?? 0)>0&&<small>Unverified: {w.result?.unverified_claims?.slice(0,2).join(' · ')}</small>}{(w.result?.evidence_sources?.length ?? 0)>0&&<small>Evidence: {w.result?.evidence_sources?.map(source=>source.role.replaceAll('_',' ')+' — '+source.task_name).slice(0,3).join(' · ')}</small>}{(w.status==='queued'||w.status==='running')&&<button className="icon-button small" onClick={()=>void cancelWorkflow(w.id)} aria-label={`Cancel ${w.title}`} title="Cancel workflow"><X size={13}/></button>}</div>)}</div>}<div className="task-preview"><div className="task-preview-top"><span>TASK GRAPH</span><span className="live-tag">LIVE</span></div><div className="graph-placeholder"><div className="graph-node root-node"><Sparkles size={13}/> Master Brain</div><div className="graph-connector"/><div className="graph-branches">{activeWorkflow?.tasks?.length?activeWorkflow.tasks.map(task=><div className={"graph-node task-node "+(task.status==="completed"?"task-complete":task.status==="running"?"task-running":(task.status==="waiting_approval"||task.status==="waiting_handoff")?"task-waiting":task.status==="failed"?"task-failed":"muted-node")} key={task.id}><span>{(task.agent_type??task.task_name).replaceAll("_"," ")}</span><small>{task.status}{task.retry_count>0?` · retry ${task.retry_count}`:""}</small></div>):<><div className="graph-node muted-node">Research</div><div className="graph-node muted-node">Builder</div><div className="graph-node muted-node">Reviewer</div></>}</div></div></div>{workflowEvents.length>0&&<div className="event-timeline"><div className="task-preview-top"><span>WORKFLOW HISTORY</span><button className="file-action" onClick={()=>void refreshWorkflowEvents(activeWorkflow?.id)}>Refresh</button></div>{workflowEvents.slice(-8).reverse().map(event=><div className="event-row" key={event.id}><span className="event-dot"/><div><strong>{event.message}</strong><small>{event.event_type.replaceAll('.',' · ')} · {new Date(event.created_at).toLocaleString()}</small></div></div>)}</div>}<div className="panel-footer"><span><span className="tiny-green"/> All systems nominal</span><button onClick={()=>setToast(true)}>View logs <ArrowUp size={12}/></button></div></aside>}</div>
 {showSettings&&<div className="file-library-overlay" onClick={()=>setShowSettings(false)}><section className="file-library settings-library" onClick={e=>e.stopPropagation()}><div className="file-library-heading"><div><span className="panel-kicker">WORKSPACE PREFERENCES</span><h3>Settings</h3><p>Manage this Mantu workspace session</p></div><button className="icon-button small" onClick={()=>setShowSettings(false)}><X size={15}/></button></div><div className="settings-row"><div><strong>Signed-in account</strong><span>{user.email??user.name??'Personal account'}</span></div></div><div className="settings-row"><div><strong>Appearance</strong><span>Choose the workspace theme</span></div><div className="settings-actions"><button className={'file-action '+(theme==='dark'?'selected-setting':'')} onClick={()=>setTheme('dark')}>Dark</button><button className={'file-action '+(theme==='light'?'selected-setting':'')} onClick={()=>setTheme('light')}>Light</button></div></div><div className="settings-row"><div><strong>AI routing</strong><span>{model}</span></div><span className="settings-hint">Change the provider from the model picker above</span></div><div className="settings-row"><div><strong>Privacy</strong><span>Provider keys stay on the server. Saved memories are treated as reference data.</span></div></div><div className="file-library-footer">{authActionError&&<div role="alert" className="file-error">{authActionError}</div>}<button className="file-action danger" onClick={signOut} disabled={authActionPending}>{authActionPending?'Signing out…':'Sign out'}</button><button className="verify-keys" onClick={()=>setShowSettings(false)}>Done</button></div></section></div>} {showMemories&&<div className="file-library-overlay" onClick={()=>setShowMemories(false)}><section className="file-library memory-library" onClick={e=>e.stopPropagation()}><div className="file-library-heading"><div><span className="panel-kicker">PERSONAL CONTEXT</span><h3>Memory Library</h3><p>Saved notes that Mantu may use as untrusted reference context</p></div><button className="icon-button small" onClick={()=>setShowMemories(false)}><X size={15}/></button></div><form className="memory-form" onSubmit={e=>{e.preventDefault();saveMemory();}}><label>Memory category<input value={memoryCategory} onChange={e=>setMemoryCategory(e.target.value)} maxLength={40} placeholder="general"/></label><label>What should Mantu remember?<textarea value={memoryDraft} onChange={e=>setMemoryDraft(e.target.value)} maxLength={4000} rows={4} placeholder="Add a useful preference, project detail, or instruction…"/></label>{memoryError&&<div className="file-error">{memoryError}</div>}<button className="verify-keys" type="submit" disabled={!memoryDraft.trim()||savingMemory}>{savingMemory?(editingMemoryId?'Updating…':'Saving…'):(editingMemoryId?'Update memory':'Save memory')}</button>{editingMemoryId&&<button className="file-action" type="button" onClick={()=>{setEditingMemoryId(null);setMemoryDraft('');setMemoryCategory('general');}}>Cancel edit</button>}</form><div className="file-library-list">{memories.length===0?<div className="file-library-empty"><strong>No saved memories yet</strong><span>Add useful context above.</span></div>:memories.map(memory=><div className="memory-row" key={memory.id}><div className="file-library-icon"><BrainCircuit size={16}/></div><div className="file-library-meta"><strong>{memory.category}</strong><span>{memory.content}</span><small>{memory.source} · importance {Number(memory.importance).toFixed(1)}</small></div><button className="file-action" onClick={()=>{setEditingMemoryId(memory.id);setMemoryDraft(memory.content);setMemoryCategory(memory.category);}}>Edit</button><button className="file-action danger" onClick={()=>deleteMemory(memory.id)}>Delete</button></div>)}</div><div className="file-library-footer"><span>{memories.length} saved memories</span><button className="verify-keys" onClick={refreshMemories}>Refresh</button></div></section></div>} {showFiles&&<div className="file-library-overlay" onClick={()=>setShowFiles(false)}><section className="file-library" onClick={e=>e.stopPropagation()}><div className="file-library-heading"><div><span className="panel-kicker">PERSONAL STORAGE</span><h3>File Library</h3><p>Private files stored with your Neon project · 25 MB per upload</p></div><button className="icon-button small" onClick={()=>setShowFiles(false)}><X size={15}/></button></div>{fileError&&<div className="file-error">{fileError}</div>}<div className="file-library-list">{files.length===0?<div className="file-library-empty">No files uploaded yet. Use the paperclip to add one.</div>:files.map(file=><div className="file-library-row" key={file.id}><div className="file-library-icon"><FileText size={16}/></div><div className="file-library-meta"><strong>{file.file_name}</strong><span>{file.mime_type||"Unknown type"} · {(file.size_bytes/1024/1024).toFixed(2)} MB</span></div><button className="file-action" onClick={()=>downloadFile(file.id)}>Download</button><button className="file-action danger" onClick={()=>deleteFile(file.id)}>Delete</button></div>)}</div><div className="file-library-footer"><span>{files.length} files</span><button className="verify-keys" onClick={()=>fileInputRef.current?.click()} disabled={uploadingFile}>{uploadingFile?"Uploading…":"Upload file"}</button></div></section></div>} {toast&&<div className="toast" onClick={()=>setToast(false)}>No workflow logs yet <button><X size={13}/></button></div>}<button className="theme-switch" onClick={()=>setTheme(theme==='dark'?'light':'dark')}>{theme==='dark'?<Sun size={16}/>:<Moon size={16}/>}<span>{theme==='dark'?'Light':'Dark'} mode</span></button></main>
}

export default function Home(){return <AuthGate>{user=><MantuChat user={user}/>}</AuthGate>;}
