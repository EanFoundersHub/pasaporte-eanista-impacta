const test=require('node:test');
const assert=require('node:assert/strict');
const api=require('../api-client.js');

function response(data,status=200){return {ok:status>=200&&status<300,status,json:async()=>data};}
function mockFetch(handler){global.fetch=async(url,options={})=>handler(String(url),options);}

test.beforeEach(()=>{const data=new Map();global.sessionStorage={getItem:key=>data.get(key)||null,setItem:(key,value)=>data.set(key,String(value)),removeItem:key=>data.delete(key)};global.PASAPORTE_CONFIG={apiBaseUrl:'https://example.test',pa08Url:'https://worker.test/api/pa08',pa09AdminUrl:'https://worker.test/api/pa09',pa11Url:'https://worker.test/api/pa11',timeoutMs:500};});

test('busca una persona sin enviar datos en la URL',async()=>{
  mockFetch((url,options)=>{assert.equal(url,'https://example.test/api/identity/search');assert.equal(options.method,'POST');assert.deepEqual(JSON.parse(options.body),{documento:'1001',correo:'persona@example.com',nombre:'Persona'});return response({status:'found',person:{id_persona:'P1'}});});
  const result=await api.searchPerson({documento:'1001',correo:'persona@example.com',nombre:'Persona'});
  assert.equal(result.person.id_persona,'P1');
});

test('conserva coincidencias ambiguas para decisión humana',async()=>{
  mockFetch(()=>response({status:'ambiguous',candidates:[{id_persona:'P2',score:.72}]}));
  const result=await api.searchPerson({nombre:'Nombre parecido'});
  assert.equal(result.status,'ambiguous');assert.equal(result.candidates[0].score,.72);
});

test('confirma identidad mediante token temporal',async()=>{
  mockFetch((url,options)=>{assert.equal(url,'https://example.test/api/universal/confirm');assert.deepEqual(JSON.parse(options.body),{token:'T1',result:'CONFIRMADA'});return response({status:'identity_confirmed'});});
  assert.equal((await api.confirmIdentity({token:'T1',result:'CONFIRMADA'})).status,'identity_confirmed');
});

test('solicita código administrativo al proxy, no a SharePoint',async()=>{
  mockFetch((url,options)=>{assert.equal(url,'https://worker.test/api/pa09');assert.deepEqual(JSON.parse(options.body),{accion:'SOLICITAR_CODIGO_ADMIN',correo:'admin@universidadean.edu.co'});return response({estado:'CODIGO_ENVIADO'});});
  assert.equal((await api.requestAdminCode('admin@universidadean.edu.co')).estado,'CODIGO_ENVIADO');
});

test('recupera resumen y detalle administrativo por separado',async()=>{
  const seen=[];mockFetch((url)=>{seen.push(url);return url.includes('/people?')?response({people:[{id_persona:'P1'}]}):response({totals:{personas:1}});});
  const summary=await api.getAdminSummary({facultad:'Ingeniería'});const people=await api.getAdminPeople({limit:25});
  assert.equal(summary.totals.personas,1);assert.equal(people.people.length,1);assert.match(seen[0],/dashboard\?facultad=Ingenier%C3%ADa/);assert.match(seen[1],/people\?limit=25/);
});

test('normaliza errores HTTP sin filtrar la respuesta completa',async()=>{
  mockFetch(()=>response({mensaje:'Acceso no autorizado.'},403));
  await assert.rejects(()=>api.requestAdminCode('otro@example.com'),error=>error instanceof api.ApiError&&error.status===403&&error.message==='Acceso no autorizado.');
});

test('un 2xx sin JSON no se acepta como resultado válido',async()=>{
  global.sessionStorage.setItem('pasaporteAccessToken','TOKEN-PERSONA');
  mockFetch(()=>({ok:true,status:200,headers:{get:name=>name==='X-Correlation-Id'?'CORR-1':null},json:async()=>{throw new SyntaxError('Unexpected end of JSON input');}}));
  await assert.rejects(()=>api.getPublishedForm('F1'),error=>error instanceof api.ApiError&&error.code==='INVALID_RESPONSE'&&error.status===200&&error.correlation==='CORR-1');
});

test('un 2xx con JSON que no es objeto se rechaza',async()=>{
  global.sessionStorage.setItem('pasaporteAccessToken','TOKEN-PERSONA');
  mockFetch(()=>response([]));
  await assert.rejects(()=>api.listExperiences(),error=>error.code==='INVALID_RESPONSE');
});

test('un error HTTP sin cuerpo legible informa el estado en vez de un texto genérico',async()=>{
  global.sessionStorage.setItem('pasaporteAccessToken','TOKEN-PERSONA');
  mockFetch(()=>({ok:false,status:502,json:async()=>{throw new SyntaxError('bad');}}));
  await assert.rejects(()=>api.listExperiences(),error=>error.code==='INVALID_RESPONSE'&&error.status===502&&/HTTP 502/.test(error.message));
});

test('un error del Worker conserva código y correlación para rastrear la ejecución',async()=>{
  global.sessionStorage.setItem('pasaporteAccessToken','TOKEN-PERSONA');
  mockFetch(()=>response({mensaje:'PA11 terminó sin enviar una respuesta (HTTP 502).',codigo:'FLUJO_SIN_RESPUESTA',correlacion:'CORR-2'},502));
  await assert.rejects(()=>api.getPublishedForm('F1'),error=>error.code==='FLUJO_SIN_RESPUESTA'&&error.correlation==='CORR-2'&&error.status===502);
});

test('una validación fallida no guarda token de sesión',async()=>{
  mockFetch(()=>response({estado:'CODIGO_INVALIDO',mensaje:'Código inválido o vencido.'},401));
  await assert.rejects(()=>api.verifyAccessCode('prueba@example.test','000000'),error=>error.status===401);
  assert.equal(global.sessionStorage.getItem('pasaporteAccessToken'),null);
});

test('conserva el token administrativo solo en la sesión',async()=>{
  mockFetch(()=>response({estado:'VALIDADO',accessToken:'TOKEN-ADMIN'}));
  await api.verifyAdminCode('admin@universidadean.edu.co','123456');
  assert.equal(global.sessionStorage.getItem('pasaporteAdminToken'),'TOKEN-ADMIN');
});

test('consulta administrativa envía filtros acotados con la sesión administrativa',async()=>{
  global.sessionStorage.setItem('pasaporteAdminToken','TOKEN-ADMIN');
  mockFetch((url,options)=>{
    assert.equal(url,'https://worker.test/api/pa09');
    assert.equal(options.headers.Authorization,'Bearer TOKEN-ADMIN');
    assert.deepEqual(JSON.parse(options.body),{accion:'CARGAR_DATOS_ADMIN',correo:'admin@universidadean.edu.co',recurso:'TRAYECTORIA_PERSONA',idPersona:'P-SINTETICA',desde:0,limite:100});
    return response({elementos:[]});
  });
  await api.loadAdminData('admin@universidadean.edu.co',{recurso:'TRAYECTORIA_PERSONA',idPersona:'P-SINTETICA',desde:0,limite:100,correoOtro:'no-enviar'});
});

test('publica formularios por PA11 con autorización temporal',async()=>{
  global.sessionStorage.setItem('pasaporteAdminToken','TOKEN-ADMIN');
  mockFetch((url,options)=>{assert.equal(url,'https://worker.test/api/pa11');assert.equal(options.headers.Authorization,'Bearer TOKEN-ADMIN');assert.equal(JSON.parse(options.body).accion,'GUARDAR_FORMULARIO');return response({estado:'FORMULARIO_GUARDADO'});});
  const result=await api.saveFormDefinition({idFormulario:'F1',nombre:'Prueba',definicion:{fields:[]}});
  assert.equal(result.estado,'FORMULARIO_GUARDADO');
});

test('impide llamar PA11 sin sesión verificada',async()=>{
  assert.throws(()=>api.registerExperience({idExperiencia:'E1'}),error=>error.code==='AUTH_REQUIRED'&&error.status===401);
});

test('consulta respuestas y promueve una inscripción solo con sesión administrativa',async()=>{
  global.sessionStorage.setItem('pasaporteAdminToken','TOKEN-ADMIN');const actions=[];
  mockFetch((_url,options)=>{actions.push(JSON.parse(options.body).accion);return response({estado:'OK',respuestas:[]});});
  await api.listFormResponses('F1');await api.selectEnrollment({idInscripcion:'I1'});await api.promoteEnrollment({idInscripcion:'I1',idExperiencia:'E1'});
  assert.deepEqual(actions,['LISTAR_RESPUESTAS','MARCAR_SELECCIONADO','MARCAR_PARTICIPANDO']);
});

test('envía adjuntos por la sesión verificada del participante',async()=>{
  global.sessionStorage.setItem('pasaporteAccessToken','TOKEN-PERSONA');
  mockFetch((_url,options)=>{assert.equal(options.headers.Authorization,'Bearer TOKEN-PERSONA');assert.equal(JSON.parse(options.body).accion,'GUARDAR_ADJUNTO');return response({estado:'ADJUNTO_GUARDADO'});});
  assert.equal((await api.saveFormAttachment({idInscripcion:'I1',nombreArchivo:'prototipo.pdf',contenidoBase64:'AA=='})).estado,'ADJUNTO_GUARDADO');
});

test('consulta el pasaporte con sesión de la persona verificada',async()=>{
  global.sessionStorage.setItem('pasaporteAccessToken','TOKEN-PERSONA');
  mockFetch((url,options)=>{assert.equal(url,'https://worker.test/api/pa11');assert.equal(options.headers.Authorization,'Bearer TOKEN-PERSONA');assert.equal(JSON.parse(options.body).accion,'OBTENER_PASAPORTE');assert.equal('idPersona' in JSON.parse(options.body),false);return response({participaciones:[{ProgramaIniciativa:'Prueba'}]});});
  assert.equal((await api.getPassport()).participaciones[0].ProgramaIniciativa,'Prueba');
});
