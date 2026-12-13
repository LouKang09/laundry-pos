"use strict";
const $=id=>document.getElementById(id);
let csrf="",workspaces=[],editing=null;
function message(s=""){$("message").textContent=s;}
async function request(path,method="GET",body){
  const response=await fetch("/admin-control/api"+path,{method,credentials:"same-origin",cache:"no-store",headers:{"Content-Type":"application/json","x-platform-csrf":csrf},...(body===undefined?{}:{body:JSON.stringify(body)})});
  const data=await response.json().catch(()=>({error:"Server unavailable"}));
  if(!response.ok)throw new Error(data.error||"Request failed");
  return data;
}
function node(tag,value){const el=document.createElement(tag);if(value!==undefined)el.textContent=value;return el;}
function showLogin(){csrf="";workspaces=[];$("dashboard").hidden=true;$("logout").hidden=true;$("login").hidden=false;$("invitation").replaceChildren();$("invitation").hidden=true;$("rows").replaceChildren();}
function showDashboard(){$("login").hidden=true;$("dashboard").hidden=false;$("logout").hidden=false;}
function date(v){return v?new Date(v).toLocaleString():"—";}
function render(){
  $("stats").replaceChildren(...[["All workspaces",workspaces.length],["Active trials",workspaces.filter(r=>r.status==="TRIAL"&&r.active).length],["Paid & active",workspaces.filter(r=>r.status==="PAID"&&r.active).length],["Access blocked",workspaces.filter(r=>!r.active).length]].map(([label,n])=>{const d=node("div");d.className="stat";d.append(node("strong",n),node("span",label));return d;}));
  const query=$("search").value.toLowerCase(),status=$("filter").value;
  const rows=workspaces.filter(r=>(!status||r.status===status)&&[r.slug,r.name,r.ownerEmail].some(v=>v.toLowerCase().includes(query))).map(r=>{
    const tr=node("tr"),td=node("td"),link=node("a",r.name);link.href="/w/"+encodeURIComponent(r.slug)+"/";td.append(link,node("div",r.slug));tr.append(td);
    for(const value of [r.ownerEmail,r.plan,r.status,date(r.expiresAt),r.active?"Enabled":"Blocked"])tr.append(node("td",value));
    const action=node("td"),button=node("button","Manage");button.className="secondary";button.disabled=["FAILED","PROVISIONING"].includes(r.status);button.addEventListener("click",()=>edit(r));action.append(button);tr.append(action);return tr;
  });
  if(!rows.length){const tr=node("tr"),td=node("td","No matching workspaces");td.colSpan=7;tr.append(td);rows.push(tr);}
  $("rows").replaceChildren(...rows);
}
async function refresh(){workspaces=await request("/workspaces");render();}
async function edit(row){
  editing=row;$("edit-title").textContent="Manage "+row.name;$("edit-error").textContent="";const f=$("edit-form").elements;f.plan.value=row.plan;f.status.value=row.status;f.remarks.value="";
  if(row.expiresAt){const d=new Date(row.expiresAt);f.expiresAt.value=new Date(d.getTime()-d.getTimezoneOffset()*60000).toISOString().slice(0,16);}else f.expiresAt.value="";
  $("history").textContent="Loading…";$("edit").showModal();
  try{const history=await request("/workspaces/"+row.slug+"/history");if(editing!==row)return;$("history").replaceChildren(...history.map(h=>node("p",date(h.created_at)+" · "+(h.old_status||"New")+" → "+h.new_status+" · "+h.remarks)));}catch(e){$("history").textContent=e.message;}
}
$("login-form").addEventListener("submit",async e=>{e.preventDefault();message();const f=e.currentTarget,button=f.querySelector("button");button.disabled=true;try{const result=await request("/login","POST",Object.fromEntries(new FormData(f)));csrf=result.csrf;f.reset();showDashboard();await refresh();}catch(e){message(e.message);}finally{button.disabled=false;}});
$("logout").addEventListener("click",async()=>{try{await request("/logout","POST",{});}catch(e){message(e.message);}finally{showLogin();}});
$("create-form").addEventListener("submit",async e=>{e.preventDefault();message();const f=e.currentTarget,button=f.querySelector("button");button.disabled=true;$("invitation").replaceChildren();$("invitation").hidden=true;try{const v=await request("/workspaces","POST",Object.fromEntries(new FormData(f)));$("invitation").append(node("strong","Workspace created — save this one-time invitation securely."),node("p",v.setupUrl),node("p","Setup key: "+v.invitation),node("p","Owner uses First-time Admin setup with the registered email."));$("invitation").hidden=false;f.reset();await refresh();}catch(e){message(e.message);await refresh().catch(()=>{});}finally{button.disabled=false;}});
$("edit-form").addEventListener("submit",async e=>{e.preventDefault();if(!editing)return;const f=e.currentTarget,button=f.querySelector("button");button.disabled=true;$("edit-error").textContent="";try{const body=Object.fromEntries(new FormData(f));body.expiresAt=body.expiresAt?new Date(body.expiresAt).toISOString():null;await request("/workspaces/"+editing.slug+"/subscription","PATCH",body);$("edit").close();await refresh();}catch(e){$("edit-error").textContent=e.message;}finally{button.disabled=false;}});
$("cancel").addEventListener("click",()=>$("edit").close());
$("refresh").addEventListener("click",()=>refresh().catch(e=>message(e.message)));
$("search").addEventListener("input",render);$("filter").addEventListener("change",render);
request("/me").then(v=>{csrf=v.csrf;showDashboard();return refresh();}).catch(()=>showLogin());