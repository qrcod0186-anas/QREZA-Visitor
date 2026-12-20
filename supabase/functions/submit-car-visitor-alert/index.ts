import { createClient } from "npm:@supabase/supabase-js@2";
const H={"Access-Control-Allow-Origin":"https://qreza.pages.dev","Access-Control-Allow-Headers":"content-type","Access-Control-Allow-Methods":"POST, OPTIONS","Vary":"Origin","Content-Type":"application/json","Cache-Control":"no-store, no-cache, must-revalidate, private","Referrer-Policy":"no-referrer","X-Content-Type-Options":"nosniff"};
const HASH=/^[a-f0-9]{64}$/;
const ALERT_TYPE_KEY=/^[a-z][a-z0-9_]{1,63}$/;
function json(body:unknown,status=200){return new Response(JSON.stringify(body),{status,headers:H});}
const ALERT_ID_UNIQUE_INDEX="owner_notifications_alert_id_uidx";
function isAlertIdDuplicateError(err:unknown):boolean{
 if(!err||typeof err!=="object")return false;
 const e=err as {code?:unknown;constraint?:unknown;message?:unknown;details?:unknown};
 if(e.code!=="23505")return false;
 const msg=typeof e.message==="string"?e.message:"";
 const det=typeof e.details==="string"?e.details:"";
 const matchesIndex=e.constraint===ALERT_ID_UNIQUE_INDEX||msg.includes(`"${ALERT_ID_UNIQUE_INDEX}"`);
 if(!matchesIndex)return false;
 if(det.includes("Key (")&&!det.includes("Key (alert_id)="))return false;
 return true;
}
const VALID_DEVICE_TYPES=new Set(["mobile","tablet","desktop","unknown"]);
const TRUSTED_IP_REGEX=/^[0-9a-fA-F:.]{3,64}$/;
function cleanMetaField(raw:unknown,maxLen:number):string|null{
 if(typeof raw!=="string")return null;
 const cleaned=raw.replace(/[\u0000-\u001F\u007F]/g,"").replace(/\s+/g," ").trim();
 return cleaned?cleaned.slice(0,maxLen):null;
}
function sanitizeDeviceMetadata(raw:unknown):Record<string,string|null>|null{
 if(!raw||typeof raw!=="object"||Array.isArray(raw))return null;
 const rec=raw as Record<string,unknown>;
 const rawType=typeof rec.deviceType==="string"?rec.deviceType:"unknown";
 const deviceType=VALID_DEVICE_TYPES.has(rawType)?rawType:"unknown";
 const cleaned:Record<string,string|null>={
  device_type:deviceType,
  vendor:cleanMetaField(rec.vendor,64),
  model:cleanMetaField(rec.model,64),
  os_name:cleanMetaField(rec.osName,40),
  os_version:cleanMetaField(rec.osVersion,40),
  browser_name:cleanMetaField(rec.browserName,40),
  browser_version:cleanMetaField(rec.browserVersion,40),
 };
 const hasAny=deviceType!=="unknown"||cleaned.vendor!==null||cleaned.model!==null||cleaned.os_name!==null||cleaned.os_version!==null||cleaned.browser_name!==null||cleaned.browser_version!==null;
 if(!hasAny)return null;
 cleaned.updated_at=new Date().toISOString();
 return cleaned;
}
function getTrustedServerIp(req:Request):string|null{
 const raw=req.headers.get("cf-connecting-ip");
 if(!raw)return null;
 const trimmed=raw.trim();
 return TRUSTED_IP_REGEX.test(trimmed)?trimmed:null;
}
async function hmac(v:string,s:string){const k=await crypto.subtle.importKey("raw",new TextEncoder().encode(s),{name:"HMAC",hash:"SHA-256"},false,["sign"]);const b=await crypto.subtle.sign("HMAC",k,new TextEncoder().encode(v));return [...new Uint8Array(b)].map(x=>x.toString(16).padStart(2,"0")).join("");}
async function verifyTurnstile(token:string,secret:string,ip:string|null){const b=new URLSearchParams({secret,response:token});if(ip)b.set("remoteip",ip);const r=await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify",{method:"POST",headers:{"Content-Type":"application/x-www-form-urlencoded"},body:b});if(!r.ok)return false;const x=await r.json();return x.success===true&&x.hostname==="qreza.pages.dev";}
Deno.serve(async(req:Request)=>{
 if(req.method==="OPTIONS")return new Response("ok",{headers:H});
 if(req.method!=="POST")return json({error:"method_not_allowed"},405);
 // Browser requests must come from the production site. Cloudflare Pages calls this
 // endpoint server-to-server and correctly has no Origin header; do not reject those.
 const origin=req.headers.get("origin");
 if(origin && origin!=="https://qreza.pages.dev")return json({error:"origin_not_allowed"},403);
 try{
  const u=Deno.env.get("SUPABASE_URL"),key=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY"),ts=Deno.env.get("TURNSTILE_SECRET_KEY"),hs=Deno.env.get("VISITOR_HMAC_SECRET");
  if(!u||!key||!ts||!hs)return json({error:"server_configuration_incomplete"},503);
  const raw=await req.text();if(!raw||new TextEncoder().encode(raw).length>16384)return json({error:"invalid_request"},413);
  const p=JSON.parse(raw);
  const sessionHash=typeof p.session_token_hash==="string"?p.session_token_hash.trim():"";
  const visitorKey=typeof p.visitor_key==="string"?p.visitor_key.trim():"";
  const alertType=typeof p.alert_type==="string"?p.alert_type:"";
  const details=typeof p.custom_details==="string"?p.custom_details.trim():null;
  const turnstile=typeof p.turnstile_token==="string"?p.turnstile_token:"";
  if(!HASH.test(sessionHash)||visitorKey.length<32||visitorKey.length>256||!ALERT_TYPE_KEY.test(alertType)||!turnstile)return json({error:"session_expired"},410);
  if(alertType==="other"&&(!details||details.length<3||details.length>1000))return json({error:"other_details_required"},400);
  if(alertType!=="other"&&details)return json({error:"unexpected_custom_details"},400);
  const db=createClient(u,key,{auth:{persistSession:false,autoRefreshToken:false}});
  const {data:sessions,error:sessionErr}=await db.rpc("verify_car_view_session",{p_session_token_hash:sessionHash});
  if(sessionErr)return json({error:"server_unavailable"},503);
  const session=Array.isArray(sessions)?sessions[0]:sessions;
  if(!session||session.is_valid!==true||typeof session.card_token_hash!=="string")return json({error:"session_expired"},410);
  const {data:card,error:cardErr}=await db.from("qr_cards").select("id,status,services!inner(service_code)").eq("qr_token_hash",session.card_token_hash).eq("status","active").eq("services.service_code","car").maybeSingle();
  if(cardErr)return json({error:"card_lookup_failed"},503);
  if(!card||card.id!==session.card_id)return json({error:"card_unavailable"},404);
  // Alert types are managed centrally. A visitor may submit only a type that is
  // active in the catalog and explicitly enabled by this card's owner.
  const {data:alertTypeRow,error:alertTypeErr}=await db.from("car_alert_types").select("alert_type_key,title_ar,is_active").eq("alert_type_key",alertType).eq("is_active",true).maybeSingle();
  if(alertTypeErr)return json({error:"alert_type_lookup_failed"},503);
  if(!alertTypeRow)return json({error:"alert_type_unavailable"},400);
  const {data:cardPreference,error:preferenceErr}=await db.from("car_card_alert_type_preferences").select("is_enabled").eq("card_id",card.id).eq("alert_type_key",alertType).maybeSingle();
  if(preferenceErr)return json({error:"alert_preference_lookup_failed"},503);
  if(!cardPreference||cardPreference.is_enabled!==true)return json({error:"alert_type_not_allowed_for_card"},403);
  const activationResult=await db.from("card_activations").select("user_id").eq("card_id",card.id).is("deactivated_at",null).maybeSingle();
  if(activationResult.error||!activationResult.data)return json({error:"card_owner_unavailable"},404);
  const trustedIp=getTrustedServerIp(req);
  if(!await verifyTurnstile(turnstile,ts,trustedIp))return json({error:"turnstile_verification_failed"},403);
  const visitorHash=await hmac(visitorKey,hs);
  // Cloudflare Pages calls this function server-to-server without forwarding a verified
  // visitor IP header; never compute network_hash from untrusted headers or client body.
  const deviceMetadata=sanitizeDeviceMetadata(p.device_metadata);
  const {data:visitorRows,error:visitorErr}=await db.rpc("register_or_update_car_visitor_device",{p_visitor_key_hash:visitorHash,p_network_hash:null,p_device_metadata:deviceMetadata});
  const visitor=Array.isArray(visitorRows)?visitorRows[0]:visitorRows;
  if(visitorErr||!visitor)return json({error:"visitor_registration_failed"},500);
  if(visitor.status!=="active")return json({error:"visitor_unavailable"},403);
  const {data:blockData,error:blockErr}=await db.rpc("check_car_visitor_block",{p_card_id:card.id,p_visitor_device_id:visitor.id});
  if(blockErr)return json({error:"block_check_failed"},503);
  const blockRow=Array.isArray(blockData)?blockData[0]:blockData;
  if(blockRow?.is_blocked===true)return json({error:"visitor_blocked"},403);
  const {data:rate,error:rateErr}=await db.rpc("register_car_visitor_action",{p_card_id:card.id,p_visitor_device_id:visitor.id,p_action_type:"alert_"+alertType});
  if(rateErr)return json({error:"rate_limit_check_failed"},503);
  if(rate?.status!=="accepted")return json({error:rate?.status==="rate_limited"?"rate_limited":rate?.status==="blocked"?"visitor_blocked":"card_unavailable",retry_after_seconds:rate?.retry_after_seconds??null},rate?.status==="rate_limited"?429:403);
  const {data:alert,error:alertErr}=await db.from("qr_card_visitor_alerts").insert({card_id:card.id,visitor_device_id:visitor.id,alert_type:alertType,custom_details:alertType==="other"?details:null}).select("id").single();
  if(alertErr||!alert)return json({error:"alert_save_failed"},500);
  const {data:preferences,error:preferencesErr}=await db.from("qr_card_notification_preferences").select("notify_on_visitor_alert").eq("card_id",card.id).eq("owner_user_id",activationResult.data.user_id).maybeSingle();
  if(preferencesErr)return json({error:"alert_saved_notification_pending",alert_id:alert.id},202);
  const shouldNotify=preferences?.notify_on_visitor_alert??true;
  if(!shouldNotify)return json({success:true,alert_id:alert.id},201);
  const bodyText=alertType==="other"?details!:alertTypeRow.title_ar;
  const {error:notifyErr}=await db.from("owner_notifications").insert({owner_user_id:activationResult.data.user_id,card_id:card.id,alert_id:alert.id,notification_type:"car_visitor_alert",title:"تنبيه جديد بخصوص سيارتك",body:bodyText});
  if(notifyErr){
   if(isAlertIdDuplicateError(notifyErr))return json({success:true,alert_id:alert.id},201);
   return json({error:"alert_saved_notification_pending",alert_id:alert.id},202);
  }
  return json({success:true,alert_id:alert.id},201);
 }catch{return json({error:"unexpected_server_error"},500);}
});
