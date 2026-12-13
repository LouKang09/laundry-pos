// Commercial-only control plane. Business records are never stored in the registry.
import crypto from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { PrismaClient } from "@prisma/client";
import { rateLimit } from "express-rate-limit";
import { z } from "./validation.js";
import { baseDb, withTenant, fail } from "./db.js";
import { seed } from "../prisma/seed.js";
const run = promisify(execFile);
const root = fileURLToPath(new URL("../../", import.meta.url));
const hash = s => crypto.createHash("sha256").update(s).digest("hex");
const random = () => crypto.randomBytes(32).toString("hex");
const equal = (a,b) => typeof a === "string" && typeof b === "string" &&
  crypto.timingSafeEqual(Buffer.from(hash(a),"hex"), Buffer.from(hash(b),"hex"));
const slugPattern = /^[a-z0-9][a-z0-9-]{2,39}$/;
const sessions = new Map();
const sessionOptions = { httpOnly:true, secure:process.env.NODE_ENV==="production", sameSite:"strict", path:"/admin-control", maxAge:4*60*60*1000 };
const active = row => ["TRIAL","PAID"].includes(row.status) && row.expires_at && new Date(row.expires_at)>new Date();
export const commercialMode = process.env.COMMERCIAL_MODE === "true";
export async function initCommercial() {
  if (!commercialMode) return;
  await baseDb.$executeRaw`CREATE TABLE IF NOT EXISTS commercial_workspaces (
    slug text PRIMARY KEY, name text NOT NULL, owner_email text NOT NULL,
    database_name text NOT NULL UNIQUE, setup_hash text NOT NULL,
    plan text NOT NULL, status text NOT NULL CHECK (status IN ('PROVISIONING','FAILED','TRIAL','PAID','UNPAID','HOLD')),
    expires_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
  )`;
  await baseDb.$executeRaw`CREATE TABLE IF NOT EXISTS commercial_subscription_audit (
    id bigserial PRIMARY KEY, slug text NOT NULL REFERENCES commercial_workspaces(slug),
    old_status text, new_status text NOT NULL, plan text NOT NULL,
    expires_at timestamptz, remarks text NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
  )`;
}
function tenantUrl(name) {
  if (!/^laundry_[a-f0-9]{32}$/.test(name)) throw new Error("Invalid tenant database");
  const url = new URL(process.env.DATABASE_URL);
  url.pathname = "/" + name;
  url.searchParams.set("schema","public");
  url.searchParams.set("connection_limit","2");
  return url.toString();
}
async function workspace(slug) {
  const [row] = await baseDb.$queryRaw`SELECT * FROM commercial_workspaces WHERE slug = ${slug}`;
  return row;
}
const publicRow = row => ({ slug:row.slug, name:row.name, ownerEmail:row.owner_email, plan:row.plan, status:row.status, expiresAt:row.expires_at, createdAt:row.created_at, active:!!active(row) });
const loginLimiter = rateLimit({windowMs:15*60*1000,limit:10,standardHeaders:"draft-8",legacyHeaders:false,skip:()=>process.env.NODE_ENV==="test"});
const adminOrigin = (req,res,next) => {
  if (req.get("origin") !== process.env.APP_URL) return res.status(403).json({error:"Origin not allowed"});
  next();
};
function requirePlatformAdmin(req,res,next) {
  const key = process.env.PLATFORM_ADMIN_KEY;
  if (!key || key.length<32) return res.status(503).json({error:"Platform admin setup required"});
  const token = req.cookies.platform_session;
  const session = typeof token==="string" && sessions.get(hash(token));
  if (!session || session.expires < Date.now() || !equal(session.keyHash,hash(key))) return res.status(401).json({error:"Platform admin sign-in required"});
  if (!["GET","HEAD","OPTIONS"].includes(req.method) && (req.get("origin")!==process.env.APP_URL || !equal(req.get("x-platform-csrf"),session.csrf))) return res.status(403).json({error:"Security token invalid"});
  req.platformSession = session;
  next();
}
const workspaceInput = z.object({
  slug:z.string().regex(slugPattern), name:z.string().trim().min(1).max(120),
  ownerEmail:z.email().transform(s=>s.toLowerCase()), plan:z.string().trim().min(1).max(80)
}).strict();
const subscriptionInput = z.object({
  status:z.enum(["TRIAL","PAID","UNPAID","HOLD"]), plan:z.string().trim().min(1).max(80),
  expiresAt:z.string().datetime({offset:true}).nullable(), remarks:z.string().trim().min(1).max(500)
}).strict();
export function installCommercial(app) {
  if (!commercialMode) return;
  app.get("/commercial",(_req,res)=>res.sendFile(fileURLToPath(new URL("./commercial-portal.html",import.meta.url))));
  app.get("/commercial/open",(req,res)=>{
    const slug=String(req.query.workspace||"").trim().toLowerCase();
    if(!slugPattern.test(slug)) return res.status(400).send("Invalid workspace code");
    res.redirect("/w/"+slug+"/");
  });
  app.get("/",(_req,res)=>res.redirect("/commercial"));
  app.get("/admin-control",(_req,res)=>res.sendFile(fileURLToPath(new URL("./commercial-admin.html",import.meta.url))));
  app.get("/admin-control.js",(_req,res)=>res.type("application/javascript").sendFile(fileURLToPath(new URL("./commercial-admin.js",import.meta.url))));
  app.use("/admin-control",(_req,res,next)=>{res.set("Cache-Control","no-store");next();});
  app.post("/admin-control/api/login",loginLimiter,adminOrigin,(req,res)=>{
    const key=process.env.PLATFORM_ADMIN_KEY;
    if (!key || key.length<32) return res.status(503).json({error:"Configure a private PLATFORM_ADMIN_KEY of at least 32 characters in Railway"});
    if (!equal(req.body?.key,key)) return res.status(401).json({error:"Invalid sign-in"});
    for (const [id,s] of sessions) if(s.expires<Date.now()) sessions.delete(id);
    if (sessions.size>=20) sessions.clear();
    const token=random(),csrf=random();
    sessions.set(hash(token),{csrf,expires:Date.now()+sessionOptions.maxAge,keyHash:hash(key)});
    res.cookie("platform_session",token,sessionOptions).json({csrf});
  });
  app.use("/admin-control/api",requirePlatformAdmin);
  app.get("/admin-control/api/me",(req,res)=>res.json({csrf:req.platformSession.csrf}));
  app.post("/admin-control/api/logout",(req,res)=>{
    sessions.delete(hash(req.cookies.platform_session));
    res.clearCookie("platform_session",{...sessionOptions,maxAge:undefined}).json({ok:true});
  });
  app.get("/admin-control/api/workspaces",async(_req,res)=>{
    const rows=await baseDb.$queryRaw`SELECT * FROM commercial_workspaces ORDER BY created_at DESC`;
    res.json(rows.map(publicRow));
  });
  app.get("/admin-control/api/workspaces/:slug/history",async(req,res)=>{
    if (!slugPattern.test(req.params.slug)) fail(400,"Invalid workspace");
    res.json(await baseDb.$queryRaw`SELECT id::text, old_status,new_status,plan,expires_at,remarks,created_at FROM commercial_subscription_audit WHERE slug=${req.params.slug} ORDER BY created_at DESC LIMIT 100`);
  });
  app.post("/admin-control/api/workspaces",async(req,res)=>{
    const v=workspaceInput.parse(req.body);
    const name="laundry_"+crypto.randomUUID().replaceAll("-","");
    const invitation=random(), expires=new Date(Date.now()+30*86400000);
    await baseDb.$executeRaw`INSERT INTO commercial_workspaces (slug,name,owner_email,database_name,setup_hash,plan,status) VALUES (${v.slug},${v.name},${v.ownerEmail},${name},${hash(invitation)},${v.plan},'PROVISIONING')`;
    let client;
    try {
      if (!/^laundry_[a-f0-9]{32}$/.test(name)) throw new Error("Invalid database");
      // PostgreSQL CREATE DATABASE cannot be parameterized; identifier is server-generated and validated.
      await baseDb.$executeRawUnsafe('CREATE DATABASE "'+name+'"');
      const url=tenantUrl(name);
      await run("npm",["run","db:migrate"],{cwd:root,env:{...process.env,DATABASE_URL:url},timeout:120000,maxBuffer:1024*1024});
      client=new PrismaClient({datasourceUrl:url});
      await withTenant(client,async()=>{
        await seed();
        const row=await client.setting.findUnique({where:{key:"business"}});
        await client.setting.update({where:{key:"business"},data:{value:{...row.value,name:v.name}}});
      });
      await baseDb.$transaction(async tx=>{
        await tx.$executeRaw`UPDATE commercial_workspaces SET status='TRIAL',expires_at=${expires},updated_at=now() WHERE slug=${v.slug}`;
        await tx.$executeRaw`INSERT INTO commercial_subscription_audit (slug,new_status,plan,expires_at,remarks) VALUES (${v.slug},'TRIAL',${v.plan},${expires},'Workspace created; 30-day trial')`;
      });
      res.status(201).json({workspace:publicRow(await workspace(v.slug)),invitation,setupUrl:process.env.APP_URL+"/w/"+v.slug+"/"});
    } catch(e) {
      await baseDb.$executeRaw`UPDATE commercial_workspaces SET status='FAILED',updated_at=now() WHERE slug=${v.slug}`;
      console.error("Commercial provisioning failed",{slug:v.slug,code:e.code||e.name});
      fail(503,"Workspace provisioning failed; access remains blocked. Review server logs.");
    } finally {if(client) await client.$disconnect();}
  });
  app.patch("/admin-control/api/workspaces/:slug/subscription",async(req,res)=>{
    const v=subscriptionInput.parse(req.body), slug=req.params.slug, expires=v.expiresAt?new Date(v.expiresAt):null;
    if (!slugPattern.test(slug)) fail(400,"Invalid workspace");
    if (["TRIAL","PAID"].includes(v.status) && (!expires || !Number.isFinite(+expires) || expires<=new Date())) fail(400,"An active subscription requires a future expiration");
    await baseDb.$transaction(async tx=>{
      const [row]=await tx.$queryRaw`SELECT * FROM commercial_workspaces WHERE slug=${slug} FOR UPDATE`;
      if(!row || ["PROVISIONING","FAILED"].includes(row.status)) fail(409,"Workspace is not ready");
      await tx.$executeRaw`UPDATE commercial_workspaces SET status=${v.status},plan=${v.plan},expires_at=${expires},updated_at=now() WHERE slug=${slug}`;
      await tx.$executeRaw`INSERT INTO commercial_subscription_audit (slug,old_status,new_status,plan,expires_at,remarks) VALUES (${slug},${row.status},${v.status},${v.plan},${expires},${v.remarks})`;
    });
    res.json(publicRow(await workspace(slug)));
  });
  app.use("/admin-control/api",(_req,res)=>res.status(404).json({error:"Unknown endpoint"}));
  // Route all business queries through a dedicated database. No default database fallback.
  app.use("/w",rateLimit({windowMs:60000,limit:600,standardHeaders:"draft-8",legacyHeaders:false}));
  app.use(async(req,res,next)=>{
    const match=req.path.match(/^\/w\/([a-z0-9][a-z0-9-]{2,39})(?=\/|$)/);
    if (!match) {
      if (req.path==="/api" || req.path.startsWith("/api/")) return res.status(404).json({error:"Workspace required"});
      if (req.path.startsWith("/w/")) return res.status(404).send("Unknown workspace");
      return next();
    }
    const row=await workspace(match[1]);
    if (!row) return res.status(404).json({error:"Workspace not found"});
    const suffix=req.url.slice(match[0].length)||"/";
    if (!active(row)) return res.status(403).json({error:"Subscription inactive. Contact Laundry POS support."});
    req.tenant=row;
    req.tenantPath=match[0];
    req.url=suffix.startsWith("/")?suffix:"/"+suffix;
    res.set("Cache-Control","no-store");
    const client=new PrismaClient({datasourceUrl:tenantUrl(row.database_name)});
    let closed=false;
    const close=()=>{if(!closed){closed=true;client.$disconnect().catch(()=>{});}};
    res.once("finish",close);
    res.once("close",close);
    return withTenant(client,()=>next());
  });
}
