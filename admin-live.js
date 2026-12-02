(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const esc = value => String(value ?? '').replace(/[&<>\'"]/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;',"'":'&#39;','"':'&quot;'}[char]));
  const value = (row, ...keys) => { for (const key of keys) { const v = row?.[key]; if (v !== undefined && v !== null && String(v).trim()) return String(v).trim(); } return ''; };
  let adminEmail = '';
  let selectedPerson = null;
  let experienceCursor = 0;
  let experienceHasMore = false;
  let experienceSearchSeq = 0;
  let experienceLoadSeq = 0;
  let experienceDetailSeq = 0;
  let trajectoryCursor = 0;
  let trajectoryHasMore = false;

  const setStatus = (id, message, error = false) => { const el = $(id); el.textContent = message; el.classList.toggle('error', error); };
  const callAdmin = async (recurso, extra = {}) => {
    const started = performance.now();
    const data = await window.PasaporteAPI.loadAdminData(adminEmail, { recurso, ...extra });
    return { data, roundTripMs: Math.round(performance.now() - started) };
  };
  const afterPaint = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));

  $('admin-email-form').addEventListener('submit', async event => {
    event.preventDefault();
    const button = $('admin-send-code');
    button.disabled = true;
    setStatus('admin-access-status', 'Solicitando el código…');
    try {
      adminEmail = $('admin-email').value.trim().toLowerCase();
      await window.PasaporteAPI.requestAdminCode(adminEmail);
      sessionStorage.setItem('impactaAdminEmail', adminEmail);
      $('admin-code-form').classList.remove('hidden');
      setStatus('admin-access-status', 'Código enviado. Revisa tu correo institucional.');
      $('admin-code').focus();
    } catch (error) { setStatus('admin-access-status', error.message, true); }
    finally { button.disabled = false; }
  });

  $('admin-code-form').addEventListener('submit', async event => {
    event.preventDefault();
    const button = $('admin-validate-code');
    button.disabled = true;
    setStatus('admin-access-status', 'Verificando el acceso…');
    try {
      adminEmail = sessionStorage.getItem('impactaAdminEmail') || $('admin-email').value.trim().toLowerCase();
      await window.PasaporteAPI.verifyAdminCode(adminEmail, $('admin-code').value.trim());
      $('admin-access').classList.add('hidden');
      $('admin-content').classList.remove('hidden');
      document.body.classList.remove('admin-locked');
      setStatus('admin-session-status', 'Acceso verificado. No se descargaron listas al iniciar.');
    } catch (error) { setStatus('admin-access-status', error.message, true); }
    finally { button.disabled = false; }
  });

  $('open-passport').addEventListener('click', () => {
    $('passport-capsule').classList.remove('hidden');
    $('experiences-capsule').classList.add('hidden');
    $('person-id').focus();
  });

  $('open-experiences').addEventListener('click', async () => {
    $('experiences-capsule').classList.remove('hidden');
    $('passport-capsule').classList.add('hidden');
    if (!$('experiences-list').dataset.loaded) await loadExperiences(0, false);
  });

  document.querySelectorAll('[data-close]').forEach(button => button.addEventListener('click', () => $(button.dataset.close).classList.add('hidden')));

  $('person-search-form').addEventListener('submit', async event => {
    event.preventDefault();
    const seq = ++experienceSearchSeq;
    selectedPerson = null;
    $('person-card').classList.add('hidden');
    $('trajectory-panel').classList.add('hidden');
    $('trajectory-list').replaceChildren();
    setStatus('person-search-status', 'Buscando el identificador exacto…');
    try {
      const { data: response, roundTripMs } = await callAdmin('PERSONA_POR_ID', { idPersona: $('person-id').value.trim() });
      if (seq !== experienceSearchSeq) return;
      const person = response.persona || response.elemento || response.elementos?.[0];
      if (!person) { setStatus('person-search-status', 'No se encontraron coincidencias para ese identificador.'); return; }
      selectedPerson = person;
      const renderStarted = performance.now();
      renderPerson(person);
      await afterPaint();
      const renderMs = Math.round(performance.now() - renderStarted);
      setStatus('person-search-status', `Coincidencia exacta encontrada · respuesta completa ${roundTripMs} ms · renderizado ${renderMs} ms. Selecciona «Consultar trayectoria» para cargar solo sus participaciones.`);
    } catch (error) { if (seq === experienceSearchSeq) setStatus('person-search-status', error.message, true); }
    finally { /* The search stays available so a newer query can supersede a slow response. */ }
  });

  function renderPerson(person) {
    const name = value(person, 'Title', 'NombreCompleto', 'Nombre') || 'Sin registrar';
    const email = value(person, 'CorreoInstitucionalOriginal', 'CorreoPersonalOriginal', 'CorreoOriginal') || 'Sin registrar';
    const phone = value(person, 'Telefono', 'TelefonoContacto', 'Celular', 'NumeroCelular') || 'Sin registrar';
    $('person-card').innerHTML = `<div><span>Nombre</span><strong>${esc(name)}</strong></div><div><span>Correo</span><strong>${esc(email)}</strong></div><div><span>Teléfono</span><strong>${esc(phone)}</strong></div><button id="load-person-trajectory" type="button">Consultar trayectoria</button>`;
    $('person-card').classList.remove('hidden');
    $('load-person-trajectory').addEventListener('click', loadTrajectory, { once: true });
  }

  async function loadTrajectory() {
    if (!selectedPerson) return;
    const button = $('load-person-trajectory');
    button.disabled = true;
    trajectoryCursor = 0;trajectoryHasMore = false;
    $('trajectory-panel').classList.remove('hidden');
    $('trajectory-list').replaceChildren();
    await loadTrajectoryPage(0, false, button);
  }

  async function loadTrajectoryPage(cursor, append, triggerButton) {
    if (!selectedPerson) return;
    const seq = experienceSearchSeq;
    const button = triggerButton || $('trajectory-next');
    button.disabled = true;
    setStatus('trajectory-status', append ? 'Cargando más participaciones…' : 'Consultando participaciones de la persona…');
    try {
      const { data: result, roundTripMs } = await callAdmin('TRAYECTORIA_PERSONA', { idPersona: value(selectedPerson, 'IDPersona', 'id_persona'), desde: cursor, limite: 100 });
      if (seq !== experienceSearchSeq) return;
      const rows = result.elementos || result.participaciones || [];
      const renderStarted = performance.now();
      renderTrajectory(rows, append);
      await afterPaint();
      const renderMs = Math.round(performance.now() - renderStarted);
      trajectoryCursor = Number(result.siguienteDesde) || cursor;
      trajectoryHasMore = result.hayMas === true || String(result.hayMas).toLowerCase() === 'true';
      $('trajectory-next').classList.toggle('hidden', !trajectoryHasMore);
      setStatus('trajectory-status', rows.length ? `Página cargada: ${rows.length} participaciones · respuesta completa ${roundTripMs} ms · renderizado ${renderMs} ms${trajectoryHasMore ? '; hay más resultados.' : '.'}` : (append ? 'No hay más participaciones.' : `Esta persona no tiene participaciones registradas · respuesta completa ${roundTripMs} ms.`));
    } catch (error) { if (seq === experienceSearchSeq) setStatus('trajectory-status', error.message, true); }
    finally {
      if (seq === experienceSearchSeq) {
        button.disabled = false;
        if (triggerButton) button.addEventListener('click', loadTrajectory, { once: true });
      }
    }
  }

  $('trajectory-next').addEventListener('click', () => loadTrajectoryPage(trajectoryCursor, true));

  function renderTrajectory(rows, append) {
    const html = rows.length ? rows.map(row => `<article class="trajectory-item"><strong>${esc(value(row,'Anio','A_x00f1_o') || 'Año no registrado')}</strong><div><h4>${esc(value(row,'ProgramaIniciativa','Title','TipoAcompanamiento') || 'Experiencia Impacta')}</h4><p>${esc(value(row,'FaseParticipacion','Fase') || 'Fase no registrada')} · ${esc(value(row,'EstadoParticipacion','Estado') || 'Estado no registrado')}</p></div></article>`).join('') : '<p class="empty">Sin participaciones registradas.</p>';
    if (append) $('trajectory-list').insertAdjacentHTML('beforeend', html); else $('trajectory-list').innerHTML = html;
  }

  async function loadExperiences(cursor, append) {
    const seq = ++experienceLoadSeq;
    const button = $('experiences-next');
    button.disabled = true;
    setStatus('experiences-status', append ? 'Cargando la siguiente página…' : 'Consultando experiencias…');
    try {
      const { data: result, roundTripMs } = await callAdmin('EXPERIENCIAS', { desde: cursor, limite: 100 });
      if (seq !== experienceLoadSeq) return;
      const rows = result.elementos || result.experiencias || [];
      const renderStarted = performance.now();
      experienceCursor = Number(result.siguienteDesde) || cursor;
      experienceHasMore = result.hayMas === true || String(result.hayMas).toLowerCase() === 'true';
      $('experiences-list').dataset.loaded = 'true';
      const html = rows.map(row => `<button class="experience-choice" type="button" data-experience="${esc(value(row,'IDExperiencia','ID','Id'))}" data-form="${esc(value(row,'IDFormulario','IdFormulario'))}"><strong>${esc(value(row,'Title','NombreExperiencia','Nombre') || 'Experiencia sin nombre')}</strong><span>${esc(value(row,'Fase','FaseParticipacion') || 'Fase no registrada')} · ${esc(value(row,'Anio') || 'Año no registrado')}</span></button>`).join('');
      if (append) $('experiences-list').insertAdjacentHTML('beforeend', html); else $('experiences-list').innerHTML = html || '<p class="empty">No hay experiencias disponibles.</p>';
      $('experiences-next').classList.toggle('hidden', !experienceHasMore);
      await afterPaint();
      const renderMs = Math.round(performance.now() - renderStarted);
      setStatus('experiences-status', rows.length ? `${rows.length} experiencias en esta página · respuesta completa ${roundTripMs} ms · renderizado ${renderMs} ms.` : (append ? `No hay más experiencias · respuesta completa ${roundTripMs} ms.` : `No se encontraron experiencias · respuesta completa ${roundTripMs} ms.`));
      $('experiences-list').querySelectorAll('[data-experience]').forEach(item => item.addEventListener('click', () => openExperience(item.dataset.experience, item.dataset.form)));
    } catch (error) { if (seq === experienceLoadSeq) setStatus('experiences-status', error.message, true); }
    finally { if (seq === experienceLoadSeq) button.disabled = false; }
  }
  $('experiences-next').addEventListener('click', () => loadExperiences(experienceCursor, true));

  async function openExperience(idExperiencia, idFormulario) {
    if (!idExperiencia) { setStatus('experiences-status', 'La experiencia no contiene un identificador válido.', true); return; }
    const seq = ++experienceDetailSeq;
    $('experience-detail').classList.remove('hidden');
    $('experience-detail-title').textContent = 'Experiencia seleccionada';
    $('experience-enrollments').textContent = 'Cargando inscripciones…';
    $('experience-responses').textContent = 'Cargando respuestas…';
    setStatus('experience-detail-status', 'Consultando registros asociados a la experiencia…');
    try {
      const [enrollmentResult, responseResult] = await Promise.all([
        callAdmin('INSCRIPCIONES_EXPERIENCIA', { idExperiencia, desde: 0, limite: 100 }),
        idFormulario ? callAdmin('RESPUESTAS_FORMULARIO', { idFormulario, desde: 0, limite: 100 }) : Promise.resolve({ elementos: [] })
      ]);
      if (seq !== experienceDetailSeq) return;
      const enrollments=enrollmentResult.data;
      const responses=responseResult.data || responseResult;
      const enrollRows = enrollments.elementos || enrollments.inscripciones || [];
      const responseRows = responses.elementos || responses.respuestas || [];
      $('experience-enrollments').innerHTML = renderSummaryRows(enrollRows, 'No hay inscripciones registradas.');
      $('experience-responses').innerHTML = renderSummaryRows(responseRows, 'No hay respuestas registradas.');
      setStatus('experience-detail-status', `${enrollRows.length} inscripciones y ${responseRows.length} respuestas en la primera página · inscripciones ${enrollmentResult.roundTripMs} ms · respuestas ${responseResult.roundTripMs ?? 0} ms.`);
    } catch (error) { if (seq === experienceDetailSeq) { $('experience-enrollments').textContent = 'No se pudo completar la consulta.'; $('experience-responses').textContent = 'No se pudo completar la consulta.'; setStatus('experience-detail-status', error.message, true); } }
  }
  function renderSummaryRows(rows, emptyText) {
    if (!rows.length) return `<p class="empty">${emptyText}</p>`;
    return `<ul class="admin-result-list">${rows.map(row => `<li>${esc(value(row,'Title','EstadoInscripcion','Estado','IDInscripcion') || 'Registro')}</li>`).join('')}</ul>`;
  }
})();
