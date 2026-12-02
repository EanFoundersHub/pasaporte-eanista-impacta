const ALLOWED_ORIGINS = new Set(['https://eanfoundershub.github.io']);
const enc = new TextEncoder();
const securityHeaders = {
  'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','Cache-Control':'no-store',
  'Permissions-Policy':'camera=(), microphone=(), geolocation=()','X-Frame-Options':'DENY'
};
const b64url = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/=/g,'').replace(/\+/g,'-').replace(/\//g,'_');
const fromB64url = text => Uint8Array.from(atob(text.replace(/-/g,'+').replace(/_/g,'/').padEnd(Math.ceil(text.length/4)*4,'=')),c=>c.charCodeAt(0));
const cors = origin => ALLOWED_ORIGINS.has(origin) ? {'Access-Control-Allow-Origin':origin,'Access-Control-Allow-Methods':'POST, OPTIONS','Access-Control-Allow-Headers':'Content-Type, Authorization','Access-Control-Expose-Headers':'X-Access-Token, X-Access-Expires-In, X-Correlation-Id','Vary':'Origin'} : {};
const json = (body,status,origin='') => new Response(JSON.stringify(body),{status,headers:{...securityHeaders,...cors(origin),'Content-Type':'application/json; charset=utf-8'}});
const withCors = (response,origin) => {
  const headers=new Headers(response.headers);
  for(const [name,value] of Object.entries({...securityHeaders,...cors(origin)}))headers.set(name,value);
  return new Response(response.body,{status:response.status,statusText:response.statusText,headers});
};
const validEmail = value => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) && value.length<=320;
const isAdmin = (email,env) => new Set(String(env.ADMIN_EMAILS||'afcaballero@universidadean.edu.co').toLowerCase().split(',').map(x=>x.trim()).filter(Boolean)).has(email);
const pickPersonId = data => String(data?.idPersona||data?.IDPersona||data?.persona?.IDPersona||data?.persona?.id_persona||'');

async function tokenKey(secret){
  if(!secret||secret.length<32) throw new Error('TOKEN_SECRET no configurado o demasiado corto.');
  return crypto.subtle.importKey('raw',enc.encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign','verify']);
}
async function signToken(claims,secret){
  const payload=b64url(enc.encode(JSON.stringify({...claims,iat:Math.floor(Date.now()/1000)})));
  const signature=await crypto.subtle.sign('HMAC',await tokenKey(secret),enc.encode(payload));
  return `${payload}.${b64url(signature)}`;
}
async function verifyToken(token,secret){
  const [payload,signature]=String(token||'').split('.');
  if(!payload||!signature) return null;
  const ok=await crypto.subtle.verify('HMAC',await tokenKey(secret),fromB64url(signature),enc.encode(payload));
  if(!ok) return null;
  const claims=JSON.parse(new TextDecoder().decode(fromB64url(payload)));
  return Number(claims.exp)>Math.floor(Date.now()/1000)?claims:null;
}
async function readBody(request,origin,maxBytes=65536){
  const length=Number(request.headers.get('Content-Length')||0);
  if(length>maxBytes) return {error:json({mensaje:'Solicitud demasiado grande.'},413,origin)};
  try{return {body:await request.json()};}catch{return {error:json({mensaje:'Solicitud inválida.'},400,origin)};}
}
// Safe operational trace: flow name, action, phase, HTTP status, Content-Type,
// body shape, duration and correlation ids only. Never URLs, headers or bodies.
const trace = event => { try{console.log(JSON.stringify({evento:'flujo',...event}));}catch{} };
const shapeOf = text => {
  if(!text.trim())return 'vacio';
  try{const value=JSON.parse(text);return Array.isArray(value)?'json-arreglo':value===null?'json-null':typeof value==='object'?'json-objeto':`json-${typeof value}`;}
  catch{return 'no-json';}
};
// Contract between the Worker and its callers: upstream() returns either
// {error: Response} (already a JSON error for the portal) or {response, data}
// where data is always a plain JSON object taken from the flow. An empty,
// non-JSON or non-object body is never passed on as if it were the flow result.
async function upstream(url,payload,origin,{awaitAsyncResponse=false,flow='Flujo',corr=''}={}){
  if(!url) return {error:json({mensaje:'Servicio no configurado.'},503,origin)};
  const started=Date.now(),accion=String(payload?.accion||'');
  let phase='SOLICITUD';
  const fail=(status,codigo,mensaje,extra={})=>{
    trace({flujo:flow,accion,fase:phase,resultado:codigo,ms:Date.now()-started,correlacion:corr,...extra});
    return {error:json({mensaje,codigo,flujo:flow,fase:phase,correlacion:corr,...extra},status,origin)};
  };
  let r;
  try{
    r=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload),redirect:'follow'});
    if(awaitAsyncResponse&&r.status===202){
      const location=r.headers.get('Location');
      if(!location)return fail(502,'SIN_UBICACION_ASINCRONA',`${flow} aceptó la solicitud sin entregar la URL para consultar su resultado.`,{estadoOrigen:202});
      phase='CONSULTA_ESTADO';
      const deadline=Date.now()+110000;
      while(Date.now()<deadline){
        const retryAfterHeader=r.headers.get('Retry-After');
        const retryAfter=retryAfterHeader===null?NaN:Number(retryAfterHeader);
        const delay=Number.isFinite(retryAfter)&&retryAfter>=0?Math.min(retryAfter*1000,5000):750;
        if(delay)await new Promise(resolve=>setTimeout(resolve,delay));
        r=await fetch(location,{method:'GET',redirect:'follow'});
        if(r.status!==202)break;
      }
      if(r.status===202)return fail(504,'FLUJO_EN_PROCESO',`${flow} sigue procesando la solicitud; consulta el estado antes de reintentar.`,{estadoOrigen:202});
    }
  }catch{return fail(502,'FLUJO_INALCANZABLE','Servicio temporalmente no disponible.');}
  const meta={estadoOrigen:r.status,tipoOrigen:(r.headers.get('Content-Type')||'').split(';')[0].trim().toLowerCase()||'ninguno',...(r.headers.get('x-ms-workflow-run-id')?{ejecucion:r.headers.get('x-ms-workflow-run-id')}:{})};
  let text='';
  try{text=await r.text();}catch{return fail(502,'RESPUESTA_ILEGIBLE',`${flow} cortó la respuesta antes de terminar (HTTP ${r.status}).`,meta);}
  const shape=shapeOf(text);
  if(shape==='vacio')return r.ok
    ?fail(502,'RESPUESTA_VACIA',`${flow} respondió HTTP ${r.status} sin contenido.`,meta)
    :fail(502,'FLUJO_SIN_RESPUESTA',`${flow} terminó sin enviar una respuesta (HTTP ${r.status}). Revisa esa ejecución en Power Automate antes de reintentar.`,meta);
  if(shape==='no-json')return fail(502,'RESPUESTA_NO_JSON',`${flow} devolvió una respuesta que no es JSON (HTTP ${r.status}, ${meta.tipoOrigen}).`,meta);
  if(shape!=='json-objeto')return fail(502,'RESPUESTA_FORMA_INVALIDA',`${flow} devolvió JSON sin el objeto esperado (HTTP ${r.status}).`,meta);
  const data=JSON.parse(text);
  if(!r.ok&&!data.mensaje&&!data.message){
    const codigo=String(data.codigo||data.estado||data.error?.code||`HTTP_${r.status}`);
    data.mensaje=`${flow} rechazó la solicitud (HTTP ${r.status} · ${codigo}).`;
    data.codigo=codigo;data.correlacion=corr;
  }
  trace({flujo:flow,accion,fase:phase,resultado:r.ok?'OK':'RECHAZO',...meta,forma:shape,ms:Date.now()-started,correlacion:corr});
  return {response:r,data};
}
async function access(request,env,kind,origin,corr=''){
  const parsed=await readBody(request,origin); if(parsed.error)return parsed.error;
  const body=parsed.body||{},accion=String(body.accion||'').trim().toUpperCase(),correo=String(body.correo||'').trim().toLowerCase(),codigo=String(body.codigo||'').trim();
  if(!validEmail(correo))return json({mensaje:'Correo inválido.'},400,origin);
  if(codigo&&!/^\d{6}$/.test(codigo))return json({mensaje:'Código inválido.'},400,origin);
  const admin=kind==='pa09';
  if(admin&&!['SOLICITAR_CODIGO_ADMIN','VALIDAR_CODIGO_ADMIN','CARGAR_DATOS_ADMIN'].includes(accion))return json({mensaje:'Acción inválida.'},400,origin);
  if(!admin&&!['SOLICITAR_CODIGO','VALIDAR_CODIGO'].includes(accion))return json({mensaje:'Acción inválida.'},400,origin);
  if(admin&&!isAdmin(correo,env))return json({mensaje:'Acceso no autorizado.'},403,origin);
  if(admin&&accion==='CARGAR_DATOS_ADMIN'){
    const token=(request.headers.get('Authorization')||'').replace(/^Bearer\s+/i,'');
    let claims;try{claims=await verifyToken(token,env.TOKEN_SECRET);}catch{return json({mensaje:'Seguridad no configurada.'},503,origin);}
    if(!claims||claims.scope!=='admin')return json({mensaje:'Sesión administrativa inválida o vencida.'},401,origin);
  }
  const target=admin?env.PA09_ADMIN_URL:env.PA08_FLOW_URL;
  const recurso=String(body.recurso||'').trim().toUpperCase();
  const recursosAdmin=new Set(['PERSONAS','PARTICIPACIONES','VALIDACIONES','REVISIONES','PERSONA_POR_ID','TRAYECTORIA_PERSONA','EXPERIENCIAS','INSCRIPCIONES_EXPERIENCIA','RESPUESTAS_FORMULARIO']);
  if(admin&&accion==='CARGAR_DATOS_ADMIN'&&!recursosAdmin.has(recurso))return json({mensaje:'Recurso administrativo no reconocido.'},400,origin);
  const desde=Math.max(0,Number.parseInt(body.desde,10)||0);
  const limite=Math.min(100,Math.max(1,Number.parseInt(body.limite,10)||100));
  const idPersona=String(body.idPersona||'').trim(),idExperiencia=String(body.idExperiencia||'').trim(),idFormulario=String(body.idFormulario||'').trim();
  if(admin&&accion==='CARGAR_DATOS_ADMIN'&&recurso==='PERSONA_POR_ID'&&!idPersona)return json({mensaje:'Ingresa un IDPersona autorizado.'},400,origin);
  if(admin&&accion==='CARGAR_DATOS_ADMIN'&&recurso==='TRAYECTORIA_PERSONA'&&!idPersona)return json({mensaje:'Falta el IDPersona seleccionado.'},400,origin);
  if(admin&&accion==='CARGAR_DATOS_ADMIN'&&recurso==='INSCRIPCIONES_EXPERIENCIA'&&!idExperiencia)return json({mensaje:'Falta la experiencia seleccionada.'},400,origin);
  if(admin&&accion==='CARGAR_DATOS_ADMIN'&&recurso==='RESPUESTAS_FORMULARIO'&&!idFormulario)return json({mensaje:'Falta el formulario seleccionado.'},400,origin);
  if([idPersona,idExperiencia,idFormulario].some(value=>value.length>160||/[\r\n]/.test(value)))return json({mensaje:'El filtro de consulta no es válido.'},400,origin);
  const payload={accion,correo,...(codigo?{codigo}:{}),...(accion==='CARGAR_DATOS_ADMIN'?{recurso,desde,limite,...(idPersona?{idPersona}:{}),...(idExperiencia?{idExperiencia}:{}),...(idFormulario?{idFormulario}:{})}:{})};
  const result=await upstream(target,payload,origin,{flow:admin?'PA09':'PA08',corr});
  if('error' in result)return result.error;
  if(result.response.ok&&accion.startsWith('VALIDAR_CODIGO')){
    const personId=pickPersonId(result.data),scope=admin?'admin':'user';
    // A participant session without a person id cannot enroll or read a passport;
    // fail here instead of issuing a token that every later PA11 call rejects.
    if(!admin&&!personId)return json({mensaje:'PA08 validó el código, pero no devolvió una identidad asociada.',codigo:'IDENTIDAD_NO_RESUELTA',flujo:'PA08',correlacion:corr},502,origin);
    result.data.accessToken=await signToken({scope,personId,...(admin?{sub:correo}:{}),exp:Math.floor(Date.now()/1000)+(admin?1800:3600)},env.TOKEN_SECRET);
    result.data.expiresIn=admin?1800:3600;
  }
  return json(result.data,result.response.status,origin);
}
async function pa11(request,env,origin,corr=''){
  const token=(request.headers.get('Authorization')||'').replace(/^Bearer\s+/i,'');
  let claims; try{claims=await verifyToken(token,env.TOKEN_SECRET);}catch{return json({mensaje:'Seguridad no configurada.'},503,origin);}
  if(!claims){
    const response=json({mensaje:'Sesión inválida o vencida.'},401,origin);
    if(ALLOWED_ORIGINS.has(origin)){
      response.headers.set('Access-Control-Allow-Origin',origin);
      response.headers.set('Access-Control-Allow-Methods','POST, OPTIONS');
      response.headers.set('Access-Control-Allow-Headers','Content-Type, Authorization');
      response.headers.set('Vary','Origin');
    }
    return response;
  }
  const parsed=await readBody(request,origin,8*1024*1024);if(parsed.error)return parsed.error;
  const body=parsed.body||{},accion=String(body.accion||'').trim().toUpperCase();
  const adminActions=new Set(['APROVISIONAR','GUARDAR_EXPERIENCIA','GUARDAR_FORMULARIO','VERIFICAR_INSCRIPCION','LISTAR_RESPUESTAS','MARCAR_SELECCIONADO','MARCAR_PARTICIPANDO']);
  const userActions=new Set(['LISTAR_EXPERIENCIAS','OBTENER_FORMULARIO','OBTENER_PASAPORTE','REGISTRAR_INSCRIPCION','GUARDAR_RESPUESTAS','GUARDAR_ADJUNTO']);
  if(!adminActions.has(accion)&&!userActions.has(accion))return json({mensaje:'Acción inválida.'},400,origin);
  if(adminActions.has(accion)&&claims.scope!=='admin')return json({mensaje:'Permiso administrativo requerido.'},403,origin);
  const payload={...body,accion};
  if(['OBTENER_PASAPORTE','REGISTRAR_INSCRIPCION','GUARDAR_RESPUESTAS','GUARDAR_ADJUNTO'].includes(accion)&&claims.scope!=='admin'){
    if(!claims.personId)return json({mensaje:'La identidad verificada no contiene un identificador.'},422,origin);
    payload.idPersona=claims.personId;
  }
  if(['MARCAR_SELECCIONADO','MARCAR_PARTICIPANDO'].includes(accion)){
    // Decision trace comes from the verified admin session, never from the browser.
    payload.decididoPor=String(claims.sub||'');
    payload.fechaDecision=new Date().toISOString();
    payload.criterio=String(body.criterio||'').trim().slice(0,500);
    payload.correlacion=corr;
  }
  const result=await upstream(env.PA11_FLOW_URL,payload,origin,{awaitAsyncResponse:true,flow:'PA11',corr});
  if('error' in result)return result.error;
  return json(result.data,result.response.status,origin);
}

async function route(request,env,corr=''){
  const url=new URL(request.url),origin=request.headers.get('Origin')||'';
  if(url.pathname==='/health'&&request.method==='GET')return json({estado:'OK',version:'3.0'},200,origin);
  if(!ALLOWED_ORIGINS.has(origin))return json({mensaje:'Origen no permitido.'},403,origin);
  if(request.method==='OPTIONS')return new Response(null,{status:204,headers:{...securityHeaders,...cors(origin)}});
  if(request.method!=='POST')return json({mensaje:'Método no permitido.'},405,origin);
  if(url.pathname==='/api/pa08')return access(request,env,'pa08',origin,corr);
  if(url.pathname==='/api/pa09')return access(request,env,'pa09',origin,corr);
  if(url.pathname==='/api/pa11')return pa11(request,env,origin,corr);
  return json({mensaje:'No encontrado.'},404,origin);
}

const correlationId = request => {
  const ray=String(request.headers.get('cf-ray')||'');
  return /^[A-Za-z0-9-]{8,64}$/.test(ray)?ray:crypto.randomUUID();
};

export default {async fetch(request,env){
  const origin=request.headers.get('Origin')||'',corr=correlationId(request);
  let response;
  try{response=withCors(await route(request,env,corr),origin);}
  catch{
    trace({flujo:'WORKER',resultado:'EXCEPCION',correlacion:corr});
    response=json({mensaje:'Error interno del servicio.',codigo:'ERROR_INTERNO',correlacion:corr},500,origin);
  }
  response.headers.set('X-Correlation-Id',corr);
  return response;
}};

export const testables={signToken,verifyToken,pickPersonId};
