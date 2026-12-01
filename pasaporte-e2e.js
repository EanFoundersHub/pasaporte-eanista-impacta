(()=>{
  'use strict';
  const TEST_TITLE='PRUEBA E2E Pasaporte - Selección y participación';
  const $=id=>document.getElementById(id);
  const esc=value=>String(value??'').replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
  let experience=null,formId='',definition=null;
  // Shows the service message plus the Worker correlation id, which is the
  // safe key to find the matching Cloudflare event and Power Automate run.
  const describe=(error,fallback)=>{
    const message=error?.message||fallback;
    return error?.correlation?`${message} · Ref. ${error.correlation}`:message;
  };
  const parseDefinition=raw=>{
    if(raw&&typeof raw==='object')return raw;
    try{return JSON.parse(String(raw||''));}
    catch{throw new Error('La definición publicada del formulario no es JSON válido.');}
  };

  // Bind before async loading. This prevents native GET navigation if the form
  // is submitted before data is ready or a later script path fails.
  $('test-experience-form').addEventListener('submit',event=>{
    event.preventDefault();
    if(!experience||!formId||!definition){
      $('experience-status').textContent='El formulario aún no está listo. No se enviaron datos.';
      return;
    }
    void submitForm(event);
  });

  $('send-code').addEventListener('click',async()=>{
    const email=$('test-email').value.trim();$('send-code').disabled=true;$('access-status').textContent='Enviando código al correo de prueba…';
    try{await window.PasaporteAPI.requestAccessCode(email);$('access-status').textContent='Código enviado. Ingresa el código para continuar.';}
    catch(error){$('access-status').textContent=describe(error,'No fue posible enviar el código.');}
    finally{$('send-code').disabled=false;}
  });

  $('access-form').addEventListener('submit',async event=>{
    event.preventDefault();$('verify-code').disabled=true;$('access-status').textContent='Verificando identidad…';
    try{
      const verified=await window.PasaporteAPI.verifyAccessCode($('test-email').value.trim(),$('test-code').value.trim());
      if(!verified.IDPersona&&!verified.idPersona&&!verified.persona?.IDPersona&&!verified.persona?.id_persona)throw new Error('La verificación no devolvió una identidad asociada. Revisa el registro de prueba.');
      const listed=await window.PasaporteAPI.listExperiences();
      experience=(listed.experiencias||[]).find(item=>(item.Nombre||item.nombre)===TEST_TITLE);
      if(!experience)throw new Error('No aparece publicada la experiencia de prueba en SharePoint.');
      formId=experience.FormularioActivoId||experience.formularioActivoId||'';
      if(!formId)throw new Error('La experiencia publicada no tiene un formulario activo asociado.');
      const result=await window.PasaporteAPI.getPublishedForm(formId);
      if(!result.formulario)throw new Error('PA11 no devolvió el formulario activo de la experiencia.');
      definition=parseDefinition(result.formulario.DefinicionJson||result.formulario.definicionJson);
      renderForm();
      $('experience-title').textContent=`2 · ${experience.Nombre||experience.nombre}`;
      $('experience-status').textContent='Formulario cargado desde el servicio PA11 conectado a SharePoint.';
      $('experience-panel').classList.remove('hidden');$('access-status').textContent='Identidad verificada. Completa el formulario publicado.';
    }catch(error){definition=null;$('access-status').textContent=describe(error,'No fue posible cargar el formulario.');}
    finally{$('verify-code').disabled=false;}
  });

  function renderField(field){
    const id=String(field.id||field.clave||'').trim();if(!id)return '';
    const name=esc(id),label=esc(field.label||field.etiqueta||id),required=field.required?' required':'';
    const options=field.options||field.opciones||[];
    if(field.type==='select'||field.tipo==='select'||field.tipo==='choice')return `<div><label for="field-${name}">${label}</label><select id="field-${name}" name="${name}"${required}><option value="">Seleccione</option>${options.map(value=>`<option>${esc(value)}</option>`).join('')}</select></div>`;
    if(field.type==='textarea'||field.tipo==='textarea')return `<div><label for="field-${name}">${label}</label><textarea id="field-${name}" name="${name}" rows="4"${required}></textarea></div>`;
    if(field.type==='checkbox'||field.tipo==='checkbox')return `<div><label><input id="field-${name}" name="${name}" type="checkbox" value="true"${required}> ${label}</label></div>`;
    const type=['email','url','number','date'].includes(field.type)?field.type:'text';
    return `<div><label for="field-${name}">${label}</label><input id="field-${name}" name="${name}" type="${type}"${required}></div>`;
  }

  function renderForm(){
    const fields=definition.fields||definition.campos||[];
    if(!fields.length)throw new Error('La definición publicada no contiene preguntas.');
    $('test-experience-form').innerHTML=fields.map(renderField).join('')+'<div class="completion-action"><button id="submit-test-form" type="submit">Enviar inscripción de prueba</button></div>';
  }

  async function submitForm(event){
    event.preventDefault();const button=$('submit-test-form');button.disabled=true;$('experience-status').textContent='Guardando inscripción y respuestas en SharePoint…';
    let idEnrollment='';
    try{
      const answers={};for(const [key,value] of new FormData(event.currentTarget).entries())answers[key]=value;
      const idExperience=experience.IDExperiencia||experience.idExperiencia||'';
      const enrollment=await window.PasaporteAPI.registerExperience({idExperiencia:idExperience,idFormulario:formId,origen:'PRUEBA_E2E_PASAPORTE'});
      idEnrollment=enrollment.id||enrollment.IDInscripcion||'';
      if(!idEnrollment)throw new Error('La respuesta de inscripción no devolvió el ID de inscripción.');
      await window.PasaporteAPI.saveFormResponses({idInscripcion:idEnrollment,idFormulario:formId,version:String(definition.version||1),respuestas:answers});
      $('experience-status').textContent=`Inscripción ${idEnrollment} guardada en SharePoint · Estado ${enrollment.estado||'INSCRITO'}${enrollment.creada===false?' (ya existía; no se duplicó)':''}. La respuesta quedó asociada a la persona verificada.`;
      button.textContent='Inscripción registrada';
      const passport=await window.PasaporteAPI.getPassport();
      renderPassport(passport.participaciones||[]);
    }catch(error){
      // If the enrollment exists but a later step failed, say so: a blind resend
      // would reuse the enrollment but could store the answers twice.
      const prefix=idEnrollment?`La inscripción ${idEnrollment} quedó registrada, pero el paso siguiente falló: `:'';
      $('experience-status').textContent=prefix+describe(error,'No se pudo completar el registro de prueba.');
      button.disabled=Boolean(idEnrollment);
    }
  }

  function renderPassport(items){
    const matching=items.filter(item=>(item.IDFilaFuente||'').startsWith('PRUEBA_E2E_')||(item.Fuente||'')==='PASAPORTE_EANISTA');
    $('passport-items').innerHTML=matching.length?matching.map(item=>`<article class="passport-stamp"><span>${esc(item.Anio||'')} · ${esc(item.FaseParticipacion||'Impacta')}</span><strong>${esc(item.ProgramaIniciativa||'Experiencia Impacta')}</strong><small>${esc(item.EstadoParticipacion||'Participación registrada')}</small></article>`).join(''):'<p class="empty">La experiencia todavía no aparece en el pasaporte. Debe llegar a PARTICIPANDO.</p>';
    $('passport-panel').classList.remove('hidden');
  }
})();

