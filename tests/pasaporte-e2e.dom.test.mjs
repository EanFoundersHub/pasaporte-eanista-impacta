// DOM test for pasaporte-e2e.js. Needs a real document, so it runs in a browser
// (with node:test/node:assert shims); under plain Node it is skipped explicitly.
import test from 'node:test';
import assert from 'node:assert/strict';

const hasDom=typeof document!=='undefined'&&typeof window!=='undefined';
const settle=async(times=8)=>{for(let i=0;i<times;i++)await new Promise(resolve=>setTimeout(resolve,0));};
const TITLE='PRUEBA E2E Pasaporte - Selección y participación';
const DEFINITION={version:2,fields:[{id:'motivacion',label:'Motivación',type:'textarea',required:true},{id:'acepta',label:'Acepto',type:'checkbox'}]};

let source='',sandbox=null;
async function mountPage(api){
  if(!source)source=await (await fetch(new URL('../pasaporte-e2e.js',import.meta.url))).text();
  if(!sandbox){sandbox=document.createElement('div');sandbox.id='e2e-sandbox';sandbox.hidden=true;document.body.append(sandbox);}
  const html=await (await fetch(new URL('../pasaporte-e2e.html',import.meta.url))).text();
  const page=new DOMParser().parseFromString(html,'text/html');
  page.querySelectorAll('script').forEach(node=>node.remove());
  sandbox.innerHTML=page.body.innerHTML; // fresh nodes: listeners from earlier mounts stay on detached elements
  window.PasaporteAPI=api;
  new Function(source)();
  const $=id=>document.getElementById(id);
  return {$,login:async()=>{$('test-email').value='prueba@example.test';$('test-code').value='123456';$('access-form').dispatchEvent(new Event('submit',{cancelable:true}));await settle();}};
}
function apiStub(overrides={}){
  const calls=[];
  const record=(name,fn)=>async(...args)=>{calls.push({name,args});return fn(...args);};
  return {calls,api:{
    requestAccessCode:record('requestAccessCode',async()=>({estado:'OK'})),
    verifyAccessCode:record('verifyAccessCode',async()=>({estado:'VERIFICADO',persona:{IDPersona:'P-SINTETICA'}})),
    listExperiences:record('listExperiences',async()=>({estado:'OK',experiencias:[{Nombre:TITLE,IDExperiencia:'EXP-SINTETICA',FormularioActivoId:'F-SINTETICO'}]})),
    getPublishedForm:record('getPublishedForm',async()=>({estado:'OK',formulario:{DefinicionJson:JSON.stringify(DEFINITION)}})),
    registerExperience:record('registerExperience',async()=>({estado:'INSCRITO',creada:true,id:'I-SINTETICA'})),
    saveFormResponses:record('saveFormResponses',async()=>({estado:'RESPUESTA_GUARDADA'})),
    getPassport:record('getPassport',async()=>({estado:'OK',participaciones:[]})),
    ...Object.fromEntries(Object.entries(overrides).map(([name,fn])=>[name,record(name,fn)]))
  }};
}
const apiError=(message,extra)=>Object.assign(new Error(message),extra);

test('acepta el IDPersona anidado de PA08 y carga el formulario publicado',{skip:!hasDom&&'requiere DOM de navegador'},async()=>{
  const {api,calls}=apiStub();const {$,login}=await mountPage(api);await login();
  assert.equal($('access-status').textContent,'Identidad verificada. Completa el formulario publicado.');
  assert.ok($('field-motivacion'));assert.ok($('field-acepta'));
  assert.deepEqual(calls.map(c=>c.name),['verifyAccessCode','listExperiences','getPublishedForm']);
  assert.equal(calls[2].args[0],'F-SINTETICO');
});

test('un fallo del Worker muestra su mensaje y la referencia de correlación',{skip:!hasDom&&'requiere DOM'},async()=>{
  const {api}=apiStub({getPublishedForm:async()=>{throw apiError('PA11 terminó sin enviar una respuesta (HTTP 502).',{code:'FLUJO_SIN_RESPUESTA',correlation:'CORR-E2E'});}});
  const {$,login}=await mountPage(api);await login();
  assert.equal($('access-status').textContent,'PA11 terminó sin enviar una respuesta (HTTP 502). · Ref. CORR-E2E');
  assert.ok($('experience-panel').classList.contains('hidden'));
});

test('una definición que no es JSON da un mensaje específico',{skip:!hasDom&&'requiere DOM'},async()=>{
  const {api}=apiStub({getPublishedForm:async()=>({estado:'OK',formulario:{DefinicionJson:'{sin cerrar'}})});
  const {$,login}=await mountPage(api);await login();
  assert.equal($('access-status').textContent,'La definición publicada del formulario no es JSON válido.');
});

test('una respuesta sin formulario da un mensaje específico',{skip:!hasDom&&'requiere DOM'},async()=>{
  const {api}=apiStub({getPublishedForm:async()=>({estado:'OK'})});
  const {$,login}=await mountPage(api);await login();
  assert.equal($('access-status').textContent,'PA11 no devolvió el formulario activo de la experiencia.');
});

test('enviar antes de cargar el formulario no navega ni llama servicios',{skip:!hasDom&&'requiere DOM'},async()=>{
  const {api,calls}=apiStub();const {$}=await mountPage(api);
  const event=new Event('submit',{cancelable:true});$('test-experience-form').dispatchEvent(event);await settle();
  assert.equal(event.defaultPrevented,true);assert.equal(calls.length,0);
  assert.equal($('experience-status').textContent,'El formulario aún no está listo. No se enviaron datos.');
});

test('la inscripción se envía por la API (POST) sin campos en la URL y luego guarda respuestas',{skip:!hasDom&&'requiere DOM'},async()=>{
  const {api,calls}=apiStub();const {$,login}=await mountPage(api);await login();
  $('field-motivacion').value='Texto sintético';$('field-acepta').checked=true;
  const before=location.href;const event=new Event('submit',{cancelable:true});
  $('test-experience-form').dispatchEvent(event);await settle();
  assert.equal(event.defaultPrevented,true);assert.equal(location.href,before);
  assert.equal($('test-experience-form').getAttribute('method'),'post');
  const reg=calls.find(c=>c.name==='registerExperience').args[0];
  assert.deepEqual(reg,{idExperiencia:'EXP-SINTETICA',idFormulario:'F-SINTETICO',origen:'PRUEBA_E2E_PASAPORTE'});
  const saved=calls.find(c=>c.name==='saveFormResponses').args[0];
  assert.deepEqual(saved,{idInscripcion:'I-SINTETICA',idFormulario:'F-SINTETICO',version:'2',respuestas:{motivacion:'Texto sintético',acepta:'true'}});
  assert.match($('experience-status').textContent,/^Inscripción I-SINTETICA guardada/);
});

test('si la inscripción existe pero fallan las respuestas, lo dice y bloquea el reenvío ciego',{skip:!hasDom&&'requiere DOM'},async()=>{
  const {api}=apiStub({saveFormResponses:async()=>{throw apiError('PA11 terminó sin enviar una respuesta (HTTP 502).',{correlation:'CORR-R'});}});
  const {$,login}=await mountPage(api);await login();
  $('field-motivacion').value='Texto sintético';
  $('test-experience-form').dispatchEvent(new Event('submit',{cancelable:true}));await settle();
  assert.equal($('experience-status').textContent,'La inscripción I-SINTETICA quedó registrada, pero el paso siguiente falló: PA11 terminó sin enviar una respuesta (HTTP 502). · Ref. CORR-R');
  assert.equal($('submit-test-form').disabled,true);
});

test('una reinscripción informa que reutilizó la existente',{skip:!hasDom&&'requiere DOM'},async()=>{
  const {api}=apiStub({registerExperience:async()=>({estado:'INSCRITO',creada:false,id:'I-SINTETICA'})});
  const {$,login}=await mountPage(api);await login();
  $('field-motivacion').value='x';
  $('test-experience-form').dispatchEvent(new Event('submit',{cancelable:true}));await settle();
  assert.match($('experience-status').textContent,/ya existía; no se duplicó/);
});

test('la trayectoria muestra la participación del Pasaporte',{skip:!hasDom&&'requiere DOM'},async()=>{
  const {api}=apiStub({getPassport:async()=>({estado:'OK',participaciones:[{Fuente:'PASAPORTE_EANISTA',IDFilaFuente:'I-SINTETICA',Anio:2026,FaseParticipacion:'Impacta',ProgramaIniciativa:TITLE,EstadoParticipacion:'PARTICIPANDO'},{Fuente:'OTRA',IDFilaFuente:'X'}]})});
  const {$,login}=await mountPage(api);await login();
  $('field-motivacion').value='x';
  $('test-experience-form').dispatchEvent(new Event('submit',{cancelable:true}));await settle();
  const stamps=$('passport-items').querySelectorAll('.passport-stamp');
  assert.equal(stamps.length,1);assert.match(stamps[0].textContent,/PARTICIPANDO/);
});
