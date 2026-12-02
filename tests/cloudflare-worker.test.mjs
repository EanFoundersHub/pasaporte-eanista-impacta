import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const here=path.dirname(fileURLToPath(import.meta.url));
const source=fs.readFileSync(path.join(here,'..','cloudflare-worker.js'),'utf8');
const worker=await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
const secret='0123456789abcdef0123456789abcdef';

test('firma y valida tokens temporales sin exponer el secreto',async()=>{
  const token=await worker.testables.signToken({scope:'admin',exp:Math.floor(Date.now()/1000)+60},secret);
  assert.equal(token.split('.').length,2);
  assert.equal((await worker.testables.verifyToken(token,secret)).scope,'admin');
  assert.equal(await worker.testables.verifyToken(`${token}x`,secret),null);
});

test('rechaza tokens vencidos',async()=>{
  const token=await worker.testables.signToken({scope:'user',exp:1},secret);
  assert.equal(await worker.testables.verifyToken(token,secret),null);
});

test('rechaza orígenes no autorizados antes de consultar Microsoft',async()=>{
  const request=new Request('https://worker.example/api/pa11',{method:'POST',headers:{Origin:'https://sitio-malicioso.example','Content-Type':'application/json'},body:'{}'});
  const response=await worker.default.fetch(request,{TOKEN_SECRET:secret});
  assert.equal(response.status,403);
  assert.equal(response.headers.get('Access-Control-Allow-Origin'),null);
});

test('el 401 de PA11 conserva CORS para el portal autorizado sin omitir validación de sesión',async()=>{
  const request=new Request('https://worker.example/api/pa11',{method:'POST',headers:{Origin:'https://eanfoundershub.github.io',Authorization:'Bearer token-invalido','Content-Type':'application/json'},body:JSON.stringify({accion:'LISTAR_RESPUESTAS',idFormulario:'F-DE-PRUEBA'})});
  const response=await worker.default.fetch(request,{TOKEN_SECRET:secret});
  assert.equal(response.status,401);
  assert.equal(response.headers.get('Access-Control-Allow-Origin'),'https://eanfoundershub.github.io');
  assert.equal(response.headers.get('Access-Control-Allow-Methods'),'POST, OPTIONS');
  assert.equal(response.headers.get('Access-Control-Allow-Headers'),'Content-Type, Authorization');
  assert.deepEqual(await response.json(),{mensaje:'Sesión inválida o vencida.'});
});

test('devuelve error controlado si la URL de PA09 no está configurada',async()=>{
  const request=new Request('https://worker.example/api/pa09',{method:'POST',headers:{Origin:'https://eanfoundershub.github.io','Content-Type':'application/json'},body:JSON.stringify({accion:'SOLICITAR_CODIGO_ADMIN',correo:'afcaballero@universidadean.edu.co'})});
  const response=await worker.default.fetch(request,{TOKEN_SECRET:secret});
  assert.equal(response.status,503);
  assert.deepEqual(await response.json(),{mensaje:'Servicio no configurado.'});
});

test('PA09 normaliza y reenvía SOLICITAR_CODIGO_ADMIN usando accion',async()=>{
  let forwarded;
  const originalFetch=globalThis.fetch;
  globalThis.fetch=async(_url,options)=>{
    forwarded=JSON.parse(options.body);
    return new Response(JSON.stringify({estado:'CODIGO_SOLICITADO'}),{status:202,headers:{'Content-Type':'application/json'}});
  };
  try{
    const request=new Request('https://worker.example/api/pa09',{method:'POST',headers:{Origin:'https://eanfoundershub.github.io','Content-Type':'application/json'},body:JSON.stringify({accion:' solicitar_codigo_admin ',correo:'admin@example.test'})});
    const response=await worker.default.fetch(request,{TOKEN_SECRET:secret,ADMIN_EMAILS:'admin@example.test',PA09_ADMIN_URL:'https://powerautomate.example/pa09'});
    assert.equal(response.status,202);
    assert.deepEqual(forwarded,{accion:'SOLICITAR_CODIGO_ADMIN',correo:'admin@example.test'});
    assert.deepEqual(await response.json(),{estado:'CODIGO_SOLICITADO'});
  }finally{globalThis.fetch=originalFetch;}
});

test('PA09 conserva la sesión administrativa, limita páginas y reenvía solo filtros permitidos',async()=>{
  const token=await worker.testables.signToken({scope:'admin',sub:'admin@example.test',exp:Math.floor(Date.now()/1000)+60},secret);
  let forwarded;const originalFetch=globalThis.fetch;
  globalThis.fetch=async(_url,options)=>{forwarded=JSON.parse(options.body);return new Response(JSON.stringify({estado:'DATOS_ADMIN',elementos:[]}),{status:200,headers:{'Content-Type':'application/json'}});};
  try{
    const request=new Request('https://worker.example/api/pa09',{method:'POST',headers:{Origin:'https://eanfoundershub.github.io',Authorization:`Bearer ${token}`,'Content-Type':'application/json'},body:JSON.stringify({accion:'CARGAR_DATOS_ADMIN',correo:'admin@example.test',recurso:'TRAYECTORIA_PERSONA',idPersona:'P-SINTETICA',desde:0,limite:900,correoOtro:'no-enviar'})});
    const response=await worker.default.fetch(request,{TOKEN_SECRET:secret,ADMIN_EMAILS:'admin@example.test',PA09_ADMIN_URL:'https://powerautomate.example/pa09'});
    assert.equal(response.status,200);
    assert.deepEqual(forwarded,{accion:'CARGAR_DATOS_ADMIN',correo:'admin@example.test',recurso:'TRAYECTORIA_PERSONA',desde:0,limite:100,idPersona:'P-SINTETICA'});
  }finally{globalThis.fetch=originalFetch;}
});

test('PA09 rechaza una consulta exacta sin el identificador requerido',async()=>{
  const token=await worker.testables.signToken({scope:'admin',sub:'admin@example.test',exp:Math.floor(Date.now()/1000)+60},secret);
  const request=new Request('https://worker.example/api/pa09',{method:'POST',headers:{Origin:'https://eanfoundershub.github.io',Authorization:`Bearer ${token}`,'Content-Type':'application/json'},body:JSON.stringify({accion:'CARGAR_DATOS_ADMIN',correo:'admin@example.test',recurso:'PERSONA_POR_ID'})});
  const response=await worker.default.fetch(request,{TOKEN_SECRET:secret,ADMIN_EMAILS:'admin@example.test',PA09_ADMIN_URL:'https://powerautomate.example/pa09'});
  assert.equal(response.status,400);assert.equal((await response.json()).mensaje,'Ingresa un IDPersona autorizado.');
});

test('una sesión de usuario no puede aprovisionar SharePoint',async()=>{
  const token=await worker.testables.signToken({scope:'user',personId:'P1',exp:Math.floor(Date.now()/1000)+60},secret);
  const request=new Request('https://worker.example/api/pa11',{method:'POST',headers:{Origin:'https://eanfoundershub.github.io',Authorization:`Bearer ${token}`,'Content-Type':'application/json'},body:JSON.stringify({accion:'APROVISIONAR'})});
  const response=await worker.default.fetch(request,{TOKEN_SECRET:secret});
  assert.equal(response.status,403);
  assert.equal(response.headers.get('Access-Control-Allow-Origin'),'https://eanfoundershub.github.io');
});

test('la inscripción usa la identidad firmada y no el ID enviado por el navegador',async()=>{
  const token=await worker.testables.signToken({scope:'user',personId:'P-VERIFICADA',exp:Math.floor(Date.now()/1000)+60},secret);
  let forwarded;
  const originalFetch=globalThis.fetch;
  globalThis.fetch=async(_url,options)=>{forwarded=JSON.parse(options.body);return new Response(JSON.stringify({estado:'INSCRITO'}),{status:201,headers:{'Content-Type':'application/json'}});};
  try{
    const request=new Request('https://worker.example/api/pa11',{method:'POST',headers:{Origin:'https://eanfoundershub.github.io',Authorization:`Bearer ${token}`,'Content-Type':'application/json'},body:JSON.stringify({accion:'REGISTRAR_INSCRIPCION',idPersona:'P-FALSIFICADA',idExperiencia:'E1'})});
    const response=await worker.default.fetch(request,{TOKEN_SECRET:secret,PA11_FLOW_URL:'https://powerautomate.example/pa11'});
    assert.equal(response.status,201);assert.equal(forwarded.idPersona,'P-VERIFICADA');
  }finally{globalThis.fetch=originalFetch;}
});

test('las respuestas usan la identidad firmada y no el ID enviado por el navegador',async()=>{
  const token=await worker.testables.signToken({scope:'user',personId:'P-VERIFICADA',exp:Math.floor(Date.now()/1000)+60},secret);
  let forwarded;const originalFetch=globalThis.fetch;
  globalThis.fetch=async(_url,options)=>{forwarded=JSON.parse(options.body);return new Response(JSON.stringify({estado:'RESPUESTA_GUARDADA'}),{status:201,headers:{'Content-Type':'application/json'}});};
  try{const request=new Request('https://worker.example/api/pa11',{method:'POST',headers:{Origin:'https://eanfoundershub.github.io',Authorization:`Bearer ${token}`,'Content-Type':'application/json'},body:JSON.stringify({accion:'GUARDAR_RESPUESTAS',idPersona:'P-FALSIFICADA',idInscripcion:'I1',idFormulario:'F1',respuestas:{a:'b'}})});const response=await worker.default.fetch(request,{TOKEN_SECRET:secret,PA11_FLOW_URL:'https://powerautomate.example/pa11'});assert.equal(response.status,201);assert.equal(forwarded.idPersona,'P-VERIFICADA');}
  finally{globalThis.fetch=originalFetch;}
});

test('los adjuntos usan la identidad firmada y el cambio a PARTICIPANDO exige administrador',async()=>{
  const user=await worker.testables.signToken({scope:'user',personId:'P-VERIFICADA',exp:Math.floor(Date.now()/1000)+60},secret);let forwarded;const originalFetch=globalThis.fetch;
  globalThis.fetch=async(_url,options)=>{forwarded=JSON.parse(options.body);return new Response(JSON.stringify({estado:'OK'}),{status:200,headers:{'Content-Type':'application/json'}});};
  try{let request=new Request('https://worker.example/api/pa11',{method:'POST',headers:{Origin:'https://eanfoundershub.github.io',Authorization:`Bearer ${user}`,'Content-Type':'application/json'},body:JSON.stringify({accion:'GUARDAR_ADJUNTO',idPersona:'P-FALSA',idInscripcion:'I1',contenidoBase64:'AA=='})});let response=await worker.default.fetch(request,{TOKEN_SECRET:secret,PA11_FLOW_URL:'https://powerautomate.example/pa11'});assert.equal(response.status,200);assert.equal(forwarded.idPersona,'P-VERIFICADA');request=new Request('https://worker.example/api/pa11',{method:'POST',headers:{Origin:'https://eanfoundershub.github.io',Authorization:`Bearer ${user}`,'Content-Type':'application/json'},body:JSON.stringify({accion:'MARCAR_PARTICIPANDO',idInscripcion:'I1'})});response=await worker.default.fetch(request,{TOKEN_SECRET:secret,PA11_FLOW_URL:'https://powerautomate.example/pa11'});assert.equal(response.status,403);}
  finally{globalThis.fetch=originalFetch;}
});

test('el pasaporte usa la identidad firmada y la selección requiere administrador',async()=>{
  const user=await worker.testables.signToken({scope:'user',personId:'P-VERIFICADA',exp:Math.floor(Date.now()/1000)+60},secret);let forwarded;const originalFetch=globalThis.fetch;
  globalThis.fetch=async(_url,options)=>{forwarded=JSON.parse(options.body);return new Response(JSON.stringify({estado:'OK'}),{status:200,headers:{'Content-Type':'application/json'}});};
  try{
    let request=new Request('https://worker.example/api/pa11',{method:'POST',headers:{Origin:'https://eanfoundershub.github.io',Authorization:`Bearer ${user}`,'Content-Type':'application/json'},body:JSON.stringify({accion:'OBTENER_PASAPORTE',idPersona:'P-FALSA'})});
    let response=await worker.default.fetch(request,{TOKEN_SECRET:secret,PA11_FLOW_URL:'https://powerautomate.example/pa11'});assert.equal(response.status,200);assert.equal(forwarded.idPersona,'P-VERIFICADA');
    request=new Request('https://worker.example/api/pa11',{method:'POST',headers:{Origin:'https://eanfoundershub.github.io',Authorization:`Bearer ${user}`,'Content-Type':'application/json'},body:JSON.stringify({accion:'MARCAR_SELECCIONADO',idInscripcion:'I1'})});
    response=await worker.default.fetch(request,{TOKEN_SECRET:secret,PA11_FLOW_URL:'https://powerautomate.example/pa11'});assert.equal(response.status,403);
  }finally{globalThis.fetch=originalFetch;}
});

test('PA11 espera el resultado final de una respuesta asíncrona antes de responder al portal',async()=>{
  const admin=await worker.testables.signToken({scope:'admin',exp:Math.floor(Date.now()/1000)+60},secret);
  const calls=[];const originalFetch=globalThis.fetch;
  globalThis.fetch=async(url,options)=>{
    calls.push({url:String(url),method:options.method});
    if(options.method==='POST')return new Response(null,{status:202,headers:{Location:'https://powerautomate.example/runs/123/status', 'Retry-After':'0'}});
    return new Response(JSON.stringify({estado:'PARTICIPANDO',participacionCreada:true}),{status:200,headers:{'Content-Type':'application/json'}});
  };
  try{
    const request=new Request('https://worker.example/api/pa11',{method:'POST',headers:{Origin:'https://eanfoundershub.github.io',Authorization:`Bearer ${admin}`,'Content-Type':'application/json'},body:JSON.stringify({accion:'MARCAR_PARTICIPANDO',idInscripcion:'I-FAKE-1'})});
    const response=await worker.default.fetch(request,{TOKEN_SECRET:secret,PA11_FLOW_URL:'https://powerautomate.example/pa11'});
    assert.equal(response.status,200);assert.deepEqual(await response.json(),{estado:'PARTICIPANDO',participacionCreada:true});
    assert.deepEqual(calls.map(x=>x.method),['POST','GET']);assert.equal(calls[1].url,'https://powerautomate.example/runs/123/status');
  }finally{globalThis.fetch=originalFetch;}
});

// --- Contrato Worker ↔ flujos: cuerpos vacíos, no JSON e incompletos -----------------
const PORTAL='https://eanfoundershub.github.io';
const FLOW_URL='https://powerautomate.example/pa11?sig=SECRETO-FICTICIO';
const userToken=()=>worker.testables.signToken({scope:'user',personId:'P-SINTETICA',exp:Math.floor(Date.now()/1000)+60},secret);
const pa11Request=(token,body)=>new Request('https://worker.example/api/pa11',{method:'POST',headers:{Origin:PORTAL,Authorization:`Bearer ${token}`,'Content-Type':'application/json'},body:JSON.stringify(body)});
async function withFetch(handler,run){
  const originalFetch=globalThis.fetch,originalLog=console.log,logs=[];
  globalThis.fetch=handler;console.log=(...args)=>logs.push(args.join(' '));
  try{return await run(logs);}finally{globalThis.fetch=originalFetch;console.log=originalLog;}
}

test('PA11 sin Response (502 vacío) llega al portal como error explícito y trazable, no como «Respuesta no disponible»',async()=>{
  const token=await userToken();
  await withFetch(async()=>new Response('',{status:502}),async logs=>{
    const response=await worker.default.fetch(pa11Request(token,{accion:'OBTENER_FORMULARIO',idFormulario:'F-SINTETICO'}),{TOKEN_SECRET:secret,PA11_FLOW_URL:FLOW_URL});
    assert.equal(response.status,502);
    assert.match(response.headers.get('Content-Type'),/application\/json/);
    assert.equal(response.headers.get('Access-Control-Allow-Origin'),PORTAL);
    const corr=response.headers.get('X-Correlation-Id');assert.ok(corr);
    const body=await response.json();
    assert.equal(body.codigo,'FLUJO_SIN_RESPUESTA');assert.equal(body.flujo,'PA11');assert.equal(body.estadoOrigen,502);
    assert.equal(body.fase,'SOLICITUD');assert.equal(body.correlacion,corr);
    assert.notEqual(body.mensaje,'Respuesta no disponible.');
    const trace=logs.join('\n');
    assert.match(trace,/FLUJO_SIN_RESPUESTA/);assert.match(trace,new RegExp(corr));
    assert.doesNotMatch(trace,/powerautomate|SECRETO|sig=|F-SINTETICO|P-SINTETICA/);
  });
});

test('PA11 con HTTP 200 y cuerpo vacío no se presenta como éxito',async()=>{
  const token=await userToken();
  await withFetch(async()=>new Response(null,{status:200}),async()=>{
    const response=await worker.default.fetch(pa11Request(token,{accion:'LISTAR_EXPERIENCIAS'}),{TOKEN_SECRET:secret,PA11_FLOW_URL:FLOW_URL});
    assert.equal(response.status,502);assert.equal((await response.json()).codigo,'RESPUESTA_VACIA');
  });
});

test('PA11 con HTTP 200 y cuerpo HTML no se presenta como éxito',async()=>{
  const token=await userToken();
  await withFetch(async()=>new Response('<html>Bad gateway</html>',{status:200,headers:{'Content-Type':'text/html'}}),async()=>{
    const response=await worker.default.fetch(pa11Request(token,{accion:'LISTAR_EXPERIENCIAS'}),{TOKEN_SECRET:secret,PA11_FLOW_URL:FLOW_URL});
    assert.equal(response.status,502);const body=await response.json();
    assert.equal(body.codigo,'RESPUESTA_NO_JSON');assert.equal(body.tipoOrigen,'text/html');assert.equal(body.estadoOrigen,200);
    assert.doesNotMatch(JSON.stringify(body),/Bad gateway/);
  });
});

test('PA11 con JSON que no es objeto se rechaza como forma inválida',async()=>{
  const token=await userToken();
  await withFetch(async()=>new Response('[]',{status:200,headers:{'Content-Type':'application/json'}}),async()=>{
    const response=await worker.default.fetch(pa11Request(token,{accion:'LISTAR_EXPERIENCIAS'}),{TOKEN_SECRET:secret,PA11_FLOW_URL:FLOW_URL});
    assert.equal(response.status,502);assert.equal((await response.json()).codigo,'RESPUESTA_FORMA_INVALIDA');
  });
});

test('un rechazo JSON del flujo sin mensaje conserva su estado HTTP y recibe un mensaje legible',async()=>{
  const token=await userToken();
  await withFetch(async()=>new Response(JSON.stringify({estado:'IDENTIDAD_REQUERIDA'}),{status:422,headers:{'Content-Type':'application/json'}}),async()=>{
    const response=await worker.default.fetch(pa11Request(token,{accion:'OBTENER_PASAPORTE'}),{TOKEN_SECRET:secret,PA11_FLOW_URL:FLOW_URL});
    assert.equal(response.status,422);const body=await response.json();
    assert.equal(body.estado,'IDENTIDAD_REQUERIDA');assert.equal(body.codigo,'IDENTIDAD_REQUERIDA');assert.match(body.mensaje,/PA11.*422/);
    assert.equal(body.correlacion,response.headers.get('X-Correlation-Id'));
  });
});

test('un rechazo JSON del flujo con mensaje propio se reenvía sin alterarlo',async()=>{
  const token=await userToken();
  await withFetch(async()=>new Response(JSON.stringify({estado:'TRANSICION_NO_PERMITIDA',mensaje:'Ya avanzó.'}),{status:409,headers:{'Content-Type':'application/json'}}),async()=>{
    const response=await worker.default.fetch(pa11Request(token,{accion:'OBTENER_PASAPORTE'}),{TOKEN_SECRET:secret,PA11_FLOW_URL:FLOW_URL});
    assert.equal(response.status,409);assert.deepEqual(await response.json(),{estado:'TRANSICION_NO_PERMITIDA',mensaje:'Ya avanzó.'});
  });
});

test('PA11 asíncrono cuyo sondeo termina en 502 vacío informa la fase de consulta',async()=>{
  const token=await userToken();
  await withFetch(async(_url,options)=>options.method==='POST'
    ?new Response(null,{status:202,headers:{Location:'https://powerautomate.example/runs/9/status?sig=SECRETO','Retry-After':'0'}})
    :new Response('',{status:502}),async logs=>{
    const response=await worker.default.fetch(pa11Request(token,{accion:'OBTENER_FORMULARIO',idFormulario:'F1'}),{TOKEN_SECRET:secret,PA11_FLOW_URL:FLOW_URL});
    assert.equal(response.status,502);const body=await response.json();
    assert.equal(body.codigo,'FLUJO_SIN_RESPUESTA');assert.equal(body.fase,'CONSULTA_ESTADO');
    assert.doesNotMatch(logs.join('\n')+JSON.stringify(body),/runs\/9|SECRETO/);
  });
});

test('PA11 202 sin Location devuelve un 502 con código',async()=>{
  const token=await userToken();
  await withFetch(async()=>new Response(null,{status:202}),async()=>{
    const response=await worker.default.fetch(pa11Request(token,{accion:'LISTAR_EXPERIENCIAS'}),{TOKEN_SECRET:secret,PA11_FLOW_URL:FLOW_URL});
    assert.equal(response.status,502);assert.equal((await response.json()).codigo,'SIN_UBICACION_ASINCRONA');
  });
});

test('PA11 que sigue en 202 hasta el límite devuelve 504 y no un éxito vacío',async()=>{
  const token=await userToken();const originalNow=Date.now;let now=originalNow();
  Date.now=()=>(now+=30000);
  try{
    await withFetch(async()=>new Response(null,{status:202,headers:{Location:'https://powerautomate.example/runs/10/status','Retry-After':'0'}}),async()=>{
      const response=await worker.default.fetch(pa11Request(token,{accion:'LISTAR_EXPERIENCIAS'}),{TOKEN_SECRET:secret,PA11_FLOW_URL:FLOW_URL});
      assert.equal(response.status,504);assert.equal((await response.json()).codigo,'FLUJO_EN_PROCESO');
    });
  }finally{Date.now=originalNow;}
});

test('un fallo de red hacia el flujo devuelve 502 con correlación',async()=>{
  const token=await userToken();
  await withFetch(async()=>{throw new TypeError('network');},async()=>{
    const response=await worker.default.fetch(pa11Request(token,{accion:'LISTAR_EXPERIENCIAS'}),{TOKEN_SECRET:secret,PA11_FLOW_URL:FLOW_URL});
    assert.equal(response.status,502);const body=await response.json();
    assert.equal(body.codigo,'FLUJO_INALCANZABLE');assert.ok(body.correlacion);
  });
});

test('PA08 entrega la sesión con el IDPersona anidado en persona',async()=>{
  await withFetch(async()=>new Response(JSON.stringify({estado:'VERIFICADO',persona:{IDPersona:'P-SINTETICA'},trayectoria:[]}),{status:200,headers:{'Content-Type':'application/json'}}),async()=>{
    const request=new Request('https://worker.example/api/pa08',{method:'POST',headers:{Origin:PORTAL,'Content-Type':'application/json'},body:JSON.stringify({accion:'VALIDAR_CODIGO',correo:'prueba@example.test',codigo:'123456'})});
    const response=await worker.default.fetch(request,{TOKEN_SECRET:secret,PA08_FLOW_URL:'https://powerautomate.example/pa08'});
    assert.equal(response.status,200);const body=await response.json();
    const claims=await worker.testables.verifyToken(body.accessToken,secret);
    assert.equal(claims.personId,'P-SINTETICA');assert.equal(claims.scope,'user');assert.equal('sub' in claims,false);
  });
});

test('PA08 que valida sin identidad no emite una sesión inútil',async()=>{
  await withFetch(async()=>new Response(JSON.stringify({estado:'VERIFICADO',persona:null}),{status:200,headers:{'Content-Type':'application/json'}}),async()=>{
    const request=new Request('https://worker.example/api/pa08',{method:'POST',headers:{Origin:PORTAL,'Content-Type':'application/json'},body:JSON.stringify({accion:'VALIDAR_CODIGO',correo:'prueba@example.test',codigo:'123456'})});
    const response=await worker.default.fetch(request,{TOKEN_SECRET:secret,PA08_FLOW_URL:'https://powerautomate.example/pa08'});
    assert.equal(response.status,502);const body=await response.json();
    assert.equal(body.codigo,'IDENTIDAD_NO_RESUELTA');assert.equal('accessToken' in body,false);
  });
});

test('la acreditación registra quién decidió desde la sesión verificada, no desde el navegador',async()=>{
  const admin=await worker.testables.signToken({scope:'admin',personId:'',sub:'coordinacion@example.test',exp:Math.floor(Date.now()/1000)+60},secret);
  let forwarded;
  await withFetch(async(_url,options)=>{forwarded=JSON.parse(options.body);return new Response(JSON.stringify({estado:'PARTICIPANDO',participacionCreada:true}),{status:200,headers:{'Content-Type':'application/json'}});},async()=>{
    const response=await worker.default.fetch(pa11Request(admin,{accion:'MARCAR_PARTICIPANDO',idInscripcion:'I-SINTETICA',decididoPor:'otra@example.test',criterio:'  Asistencia verificada en lista firmada  '}),{TOKEN_SECRET:secret,PA11_FLOW_URL:FLOW_URL});
    assert.equal(response.status,200);
    assert.equal(forwarded.decididoPor,'coordinacion@example.test');
    assert.equal(forwarded.criterio,'Asistencia verificada en lista firmada');
    assert.match(forwarded.fechaDecision,/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    assert.equal(forwarded.correlacion,response.headers.get('X-Correlation-Id'));
  });
});

test('el token administrativo incluye el correo verificado como sujeto',async()=>{
  await withFetch(async()=>new Response(JSON.stringify({estado:'VALIDADO'}),{status:200,headers:{'Content-Type':'application/json'}}),async()=>{
    const request=new Request('https://worker.example/api/pa09',{method:'POST',headers:{Origin:PORTAL,'Content-Type':'application/json'},body:JSON.stringify({accion:'VALIDAR_CODIGO_ADMIN',correo:'Admin@Example.test',codigo:'123456'})});
    const response=await worker.default.fetch(request,{TOKEN_SECRET:secret,ADMIN_EMAILS:'admin@example.test',PA09_ADMIN_URL:'https://powerautomate.example/pa09'});
    assert.equal(response.status,200);
    const claims=await worker.testables.verifyToken((await response.json()).accessToken,secret);
    assert.equal(claims.scope,'admin');assert.equal(claims.sub,'admin@example.test');
  });
});

test('PA11 espera 750 ms entre sondeos cuando el 202 no trae Retry-After',async()=>{
  const admin=await worker.testables.signToken({scope:'admin',exp:Math.floor(Date.now()/1000)+60},secret);
  const calls=[];const delays=[];const originalFetch=globalThis.fetch;const originalTimeout=globalThis.setTimeout;
  globalThis.setTimeout=(callback,ms,...args)=>{delays.push(ms);return originalTimeout(callback,0,...args);};
  globalThis.fetch=async(_url,options)=>{
    calls.push(options.method);
    if(options.method==='POST')return new Response(null,{status:202,headers:{Location:'https://powerautomate.example/runs/456/status'}});
    return new Response(JSON.stringify({estado:'OK'}),{status:200,headers:{'Content-Type':'application/json'}});
  };
  try{
    const request=new Request('https://worker.example/api/pa11',{method:'POST',headers:{Origin:'https://eanfoundershub.github.io',Authorization:`Bearer ${admin}`,'Content-Type':'application/json'},body:JSON.stringify({accion:'OBTENER_PASAPORTE'})});
    const response=await worker.default.fetch(request,{TOKEN_SECRET:secret,PA11_FLOW_URL:'https://powerautomate.example/pa11'});
    assert.equal(response.status,200);assert.deepEqual(await response.json(),{estado:'OK'});
    assert.deepEqual(calls,['POST','GET']);assert.deepEqual(delays,[750]);
  }finally{globalThis.fetch=originalFetch;globalThis.setTimeout=originalTimeout;}
});
