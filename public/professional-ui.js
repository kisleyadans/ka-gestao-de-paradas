(function () {
  'use strict';
  const byId = id => document.getElementById(id);
  const paths = {
    dashboard:'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
    atividades:'M8 5h13 M8 12h13 M8 19h13 M3 5h.01 M3 12h.01 M3 19h.01',
    curvas:'M3 3v18h18 M6 17l5-6 4 2 5-8',
    avanco:'M4 16v5h5L21 9l-5-5L4 16z M13 7l5 5',
    reuniao:'M21 11a8 8 0 0 1-8 8H6l-4 3V11a9 9 0 0 1 19 0z M7 10h9 M7 14h5',
    contatos:'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2 M15 3a4 4 0 0 1 0 8 M22 21v-2a4 4 0 0 0-3-3.87 M13 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0',
    report:'M14 2H5v20h14V7z M14 2v6h5 M8 12h8 M8 16h8',
    inserir:'M12 4v16 M4 12h16',
    filter:'M3 4h18L14 12v7l-4 2v-9z',
    print:'M6 9V3h12v6 M6 18H3V9h18v9h-3 M6 14h12v8H6z',
    shield:'M12 2l9 4v6c0 6-9 10-9 10S3 18 3 12V6z M8 12l3 3 5-6',
  };
  function icon(name) {
    return '<svg class="ka-pro-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="'+(paths[name]||paths.dashboard)+'"/></svg>';
  }
  const names = {dashboard:'Visão geral',atividades:'Atividades',curvas:'Curva S',avanco:'Avanço em campo',reuniao:'Plano de ação',contatos:'Contatos',report:'Relatório da parada',inserir:'Nova atividade'};
  function viewName() { return document.querySelector('.view.active')?.id.replace('view-','') || 'dashboard'; }
  function goTo(view) {
    const button = [...document.querySelectorAll('.tabs .tab')].find(b => (b.getAttribute('onclick')||'').includes("showTab('"+view+"'"));
    if (button) button.click();
  }
  function cleanHeading(node) {
    if (!node) return;
    for (const child of node.childNodes) if (child.nodeType===3) child.textContent=child.textContent.replace(/^[^\p{L}\p{N}]+/u,'');
  }
  function arrangeDashboard() {
    const board=document.querySelector('#view-dashboard .cc-dashboard');
    if(!board) return;
    const headline=board.querySelector('.cc-command-header');
    const kpis=byId('controlKpis');
    if(headline && kpis) headline.after(kpis);
    const perf=board.querySelector('.cc-performance-grid');
    const perfTitle=perf?.previousElementSibling;
    if(kpis && perf && perfTitle?.classList.contains('cc-section-heading')) {
      kpis.after(perfTitle); perfTitle.after(perf);
    }
    const hero=board.querySelector('.cc-hero-grid');
    if(perf && hero) perf.after(hero);
    const disc=board.querySelector('.cc-disc-farol-card');
    const areas=board.querySelector('.cc-area-card');
    if(disc && areas){disc.classList.add('ka-pro-disciplines');areas.after(disc);}
    const details=board.querySelector('.cc-details');
    if(details && !details.querySelector('.control-card')) details.remove();
    board.querySelectorAll('.control-card-header h3').forEach(cleanHeading);
    board.querySelectorAll('.cc-section-heading').forEach(section=>{
      if(section.textContent.includes('Controles de liberação')){
        const strong=section.querySelector('strong');if(strong)strong.textContent='Pontos de atenção';
        const small=section.querySelector('small');if(small)small.textContent='Impeditivas, caminho crítico e mudanças de escopo';
      }
    });
    const subtitle=board.querySelector('.cc-command-time small');
    if(subtitle)subtitle.textContent='Referência dos cálculos';
    const title=headline?.querySelector('h2');if(title)title.textContent='A parada, em uma visão.';
  }
  function init() {
    if(byId('kaProTopbar')) return;
    document.body.classList.add('ka-pro');
    const wrap=document.querySelector('.wrap');if(!wrap) return;
    const bar=document.createElement('div');bar.id='kaProTopbar';bar.className='ka-pro-topbar no-print';
    bar.innerHTML='<div><div class="ka-pro-breadcrumb">K.A Gestão de Paradas <span>/</span> Operação</div><h1 class="ka-pro-page-title" id="kaProPageTitle">Visão geral</h1></div><div class="ka-pro-top-actions"><button type="button" class="ka-pro-print admin-hide" id="kaProPrint">'+icon('print')+'Exportar PDF</button></div>';
    wrap.prepend(bar);
    const access=byId('pcmAdminBar');if(access)bar.querySelector('.ka-pro-top-actions').append(access);
    byId('kaProPrint').addEventListener('click',()=>{
      const view=viewName();
      const handlers={dashboard:'generateDashboardPdf',report:'printReport',reuniao:'printMeeting'};
      if(handlers[view]&&typeof window[handlers[view]]==='function')window[handlers[view]]();
      else window.print();
    });
    document.querySelectorAll('.tabs .tab').forEach(button=>{
      const action=button.getAttribute('onclick')||'';
      const view=action.match(/showTab\('([^']+)'/)?.[1] || (action.includes('openNewActivity')?'inserir':null);
      if(!view||!names[view])return;
      button.innerHTML='<span class="ka-nav-icon">'+icon(view)+'</span><span class="ka-nav-label">'+names[view]+'</span>';
      button.title=names[view];
    });
    const navTitle=document.querySelector('.ka-nav-title');if(navTitle)navTitle.textContent='Acompanhamento';
    const toolbar=document.querySelector('.toolbar');
    if(toolbar){
      const tools=document.createElement('details');tools.className='ka-pro-tools admin-hide no-print';tools.id='kaProTools';
      tools.innerHTML='<summary>'+icon('atividades')+'Importar, exportar e ferramentas da base</summary>';
      toolbar.before(tools);tools.append(toolbar);
    }
    const filters=byId('filtersCard');
    if(filters){
      const title=filters.querySelector('.section-title h2');if(title)title.textContent='Filtrar atividades';
      const grid=filters.querySelector('.filter-grid,.filters');
      if(grid){
        grid.classList.add('filter-grid');
        const order=['fDisciplina','fArea','fOM','fEquipamento','fStatus'];
        order.forEach(id=>{const field=byId(id);if(field?.parentElement)grid.append(field.parentElement);});
        const ref=byId('refTime')?.parentElement;
        if(ref){ref.classList.add('ka-filter-reference');grid.append(ref);}
        const actions=[...grid.children].find(n=>n.querySelector('button[onclick="useNow()"]'));
        if(actions){actions.classList.add('ka-filter-actions');grid.append(actions);}
      }
    }
    // Delay expensive recalculation while typing; selectors still apply immediately.
    ['fOM','fEquipamento','avBusca','avEquipamento','avOM'].forEach(id=>{
      const field=byId(id);if(!field)return;field.removeAttribute('oninput');let timer;
      field.addEventListener('input',()=>{clearTimeout(timer);timer=setTimeout(()=>id.startsWith('av')?window.avRender?.():window.renderAll?.(),220);});
    });
    const avFilters=byId('avBusca')?.parentElement?.parentElement;if(avFilters)avFilters.classList.add('ka-pro-av-filters');
    document.querySelectorAll('.ka-editor-field,.ka-filter-field,.ka-pro-av-filters>div').forEach(field=>{
      const label=field.querySelector('label'),input=field.querySelector('input[id],select[id],textarea[id]');
      if(label&&input&&!label.htmlFor)label.htmlFor=input.id;
    });
    const sharedStatus=byId('kaSharedStatus');if(sharedStatus){sharedStatus.setAttribute('role','status');sharedStatus.setAttribute('aria-live','polite');}
    const planHelp=document.querySelector('#view-reuniao .meeting-card>p.small-muted');
    if(planHelp)planHelp.textContent='Edite as ações na tabela e confira a confirmação no status online. Exporte uma cópia de segurança ao encerrar o turno.';
    const table=byId('activityTable');
    if(table){
      const help=document.createElement('div');help.className='ka-pro-table-help';
      help.innerHTML='<span>Duplo clique na atividade para editar. As descrições são exibidas por completo.</span><span>Deslize a tabela para ver as demais colunas →</span>';
      table.closest('.table-wrap')?.after(help);
    }
    arrangeDashboard();
    const health=document.createElement('details');health.id='kaProHealth';health.className='ka-pro-health admin-hide no-print';
    health.innerHTML='<summary>Cópia de segurança</summary><p id="kaProHealthText">Exporte uma cópia dos dados ao encerrar o turno. A atualização visual mantém o funcionamento online existente.</p><button type="button" id="kaProBackup">Baixar cópia de segurança</button>';
    wrap.append(health);
    byId('kaProBackup').addEventListener('click',()=>window.exportJSON?.());
    function syncView(){
      const view=viewName();byId('kaProPageTitle').textContent=names[view]||'Gestão de paradas';
      document.querySelectorAll('.tabs .tab').forEach(b=>b.setAttribute('aria-current',b.classList.contains('active')?'page':'false'));
      const print=byId('kaProPrint');
      print.innerHTML=icon('print')+(view==='report'?'Exportar relatório PDF':'Exportar PDF');
      print.hidden=!['dashboard','report','reuniao'].includes(view);
    }
    const observer=new MutationObserver(syncView);
    document.querySelectorAll('.view').forEach(view=>observer.observe(view,{attributes:true,attributeFilter:['class']}));
    syncView();
    window.kaProfessionalUI={goTo,refresh:syncView};
  }
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',init);else init();
})();

(function () {
  "use strict";
  const byId = id => document.getElementById(id);
  const formatDate = new Intl.DateTimeFormat("pt-BR", {dateStyle:"short",timeStyle:"short"});
  const clock = value => Number.isFinite(value) ? formatDate.format(new Date(value)) : "A confirmar";
  const readinessFields = {team:"Equipe", materials:"Material", tools:"Ferramental", access:"Acesso", release:"Liberação"};
  const types = {milestone:"Marco de entrega", readiness:"Prontidão da frente", decision:"Decisão do turno", scope:"Mudança de escopo"};
  const causes = ["Liberação", "Recursos", "Planejamento", "Retrabalho", "Escopo", "Outra"];
  const nextHours = 6;
  let root;
  let status;
  let body;
  let dialog;
  let editor;
  let editedId;
  let mode;

  function element(tag, value, parent) {
    const node = document.createElement(tag);
    if (value !== null) node.textContent = value;
    if (parent) parent.append(node);
    return node;
  }

  function button(label, parent, action) {
    const node = element("button", label, parent);
    node.type = "button";
    node.className = "secondary";
    node.addEventListener("click", action);
    return node;
  }

  const records = () => window.kaShutdownControl || [];
  const activities = () => window.activities || [];
  const isAdmin = () => document.body.classList.contains("admin-mode") && typeof window.kaSetShutdownControl === "function";
  const labelActivity = a => [a.codigo, a.equipamento, a.atividade].filter(Boolean).join(" · ");
  const reference = () => {
    const configured = Date.parse(byId("refTime")?.value);
    return Number.isFinite(configured) ? configured : Date.now();
  };

  function section(label, parent) {
    const node = element("section", null, parent);
    element("h3", label, node);
    return node;
  }

  function line(parent, title, detail) {
    const item = element("article", null, parent);
    element("strong", title, item);
    if (detail) element("div", detail, item);
    return item;
  }

  function editButton(item, parent, text = "Editar") {
    if (isAdmin()) button(text, parent, () => openEditor(item.type, item));
  }

  function render() {
    if (!root || !body) return;
    body.replaceChildren();
    const list = activities();
    const data = records();
    const now = reference();
    const activityById = new Map(list.map(a => [a.id, a]));
    const readinessById = new Map(data.filter(a => a.type === "readiness").map(a => [a.activityId, a]));
    const forecast = window.kaForecastShutdownActivities?.(list, data, now) || new Map();
    const scope = data.find(item => item.id === "shutdown-window");
    const active = section("Parada ativa", body);
    const scopeLabel = scope ? scope.name + " · " + clock(Date.parse(scope.start)) + " a " + clock(Date.parse(scope.finish))
      : "Base operacional em uso";
    line(active, scopeLabel, window.kaShutdownExcludedCount
      ? window.kaShutdownExcludedCount + " atividade(s) fora da janela da parada. Confira as datas." : "");
    if (isAdmin()) button("Definir janela da parada", active, () => openEditor("window", scope));

    const milestones = section("Marcos e previsão de retorno", body);
    const configuredMarcos = data.filter(item => item.type === "milestone").sort((a,b) => a.deadline.localeCompare(b.deadline));
    if (!configuredMarcos.length) element("p", "Cadastre os marcos e vincule as atividades que determinam cada entrega.", milestones);
    for (const item of configuredMarcos) {
      const target = forecast.get(item.activityId);
      const estimated = item.actual ? Date.parse(item.actual) : target?.finish;
      const risk = Number.isFinite(estimated) ? Math.round((estimated - Date.parse(item.deadline)) / 60_000) : null;
      const driver = activityById.get(target?.driverId);
      const delta = risk === null ? "impacto a confirmar" : risk > 0 ? "+" + risk + " min" : "no prazo";
      const suffix = item.actual ? "Realizado " : "Previsão ";
      const row = line(milestones, item.name + " · " + item.area,
        "Linha de base " + clock(Date.parse(item.baselineDeadline || item.deadline)) + " · Marco " + clock(Date.parse(item.deadline))
        + " · " + suffix + clock(estimated) + " · " + delta);
      element("div", [driver && labelActivity(driver), item.owner, item.criterion].filter(Boolean).join(" · "), row);
      editButton(item,row);
    }
    if (isAdmin()) button("Adicionar marco", milestones, () => openEditor("milestone"));

    const readiness = section("Prontidão das próximas " + nextHours + " horas", body);
    const upcoming = list.filter(a => {
      const result = forecast.get(a.id);
      const start = result?.start ?? Date.parse(a.inicio);
      return !result?.completed && !result?.cancelled && start <= now + nextHours * 3_600_000
        && (result?.finish ?? Date.parse(a.termino)) >= now;
    }).sort((a,b) => {
      const first = readinessById.get(a.id);
      const second = readinessById.get(b.id);
      return Number(isReady(first)) - Number(isReady(second)) || String(a.inicio).localeCompare(String(b.inicio));
    });
    const max = 15;
    if (!upcoming.length) element("p", "Nenhuma frente prevista para essa janela.", readiness);
    for (const activity of upcoming.slice(0,max)) {
      const item = readinessById.get(activity.id);
      const pending = Object.entries(readinessFields).filter(([key]) => item?.[key] !== "Confirmado").map(([,title]) => title);
      const summary = pending.length ? "A confirmar " + pending.join(", ") : "Prontidão confirmada";
      const row = line(readiness, labelActivity(activity),
        [activity.area, clock(forecast.get(activity.id)?.start ?? Date.parse(activity.inicio)), summary, item?.owner, item?.deadline && clock(Date.parse(item.deadline))].filter(Boolean).join(" · "));
      if (item?.note) element("div",item.note,row);
      editButton({type:"readiness", activityId:activity.id, ...item}, row, "Revisar prontidão");
    }
    if (upcoming.length > max) element("p", "Mostrando " + max + " de " + upcoming.length + " frentes.", readiness);
    if (isAdmin()) button("Selecionar outra atividade", readiness, () => openEditor("readiness"));

    const handover = section("Decisões e passagem de turno", body);
    const actions = data.filter(item => item.type === "decision" || item.type === "scope");
    const pendingActions = actions.filter(item => item.status !== "Encerrada").sort((a,b) => a.deadline.localeCompare(b.deadline));
    if (!pendingActions.length) element("p", "Nenhuma decisão em aberto.", handover);
    for (const action of pendingActions) addAction(handover, action);
    if (isAdmin()) {
      button("Registrar decisão", handover, () => openEditor("decision"));
      button("Registrar mudança de escopo", handover, () => openEditor("scope"));
    }

    const analysis = section("Encerramento e causas dos desvios", body);
    const completed = actions.filter(item => item.status === "Encerrada");
    const totals = new Map();
    for (const item of completed) {
      if (item.cause) totals.set(item.cause, (totals.get(item.cause) || 0) + Number(item.impactMinutes || 0));
    }
    if (!completed.length) element("p", "As decisões encerradas e os impactos registrados aparecem aqui.", analysis);
    for (const [cause, minutes] of [...totals].sort((a,b)=>b[1]-a[1])) line(analysis, cause, minutes + " min registrados");
    for (const action of completed) addAction(analysis, action);
  }

  function isReady(record) {
    return Object.keys(readinessFields).every(key => record?.[key] === "Confirmado");
  }

  function addAction(parent, item) {
    const impact = Number.isFinite(item.impactMinutes) ? item.impactMinutes + " min" : "";
    const row = line(parent, types[item.type] + " · " + item.name,
      [item.status,item.owner,clock(Date.parse(item.deadline)),impact,item.cause].filter(Boolean).join(" · "));
    if (item.note) element("div",item.note,row);
    editButton(item,row);
  }

  function field(record, name, label, type = "text", required = false, options = []) {
    const wrapper = element("label", label, editor);
    const input = element(type === "select" ? "select" : type === "textarea" ? "textarea" : "input", null, wrapper);
    input.name = name;
    input.required = required;
    if (type === "select") {
      element("option", "Selecionar", input).value = "";
      for (const option of options) {
        const [value, text] = Array.isArray(option) ? option : [option,option];
        element("option", text, input).value = value;
      }
    } else if (type === "number") {
      input.type = "number"; input.min = "0"; input.max = "10080";
    } else if (type === "textarea") {
      input.maxLength = 500;
    } else {
      input.type = type; input.maxLength = 160;
    }
    input.value = record?.[name] ?? "";
  }

  function openEditor(type, record) {
    if (!isAdmin()) return;
    editor.replaceChildren();
    status.textContent = "";
    mode = type;
    editedId = record?.id || "";
    element("h3", types[type] || "Janela da parada", editor);
    if (type === "window") {
      field(record,"name","Nome da parada","text",true);
      field(record,"start","Início da janela","datetime-local",true);
      field(record,"finish","Fim da janela","datetime-local",true);
      element("p","A janela filtra o painel atual pela interseção com o cronograma. Confirme o período com a operação antes de salvar.",editor);
    } else if (type === "milestone" || type === "readiness") {
      const options = activities().map(a => [a.id,labelActivity(a)]);
      field(record,"activityId","Atividade associada","select",true,options);
      field(record,"owner","Responsável","text",true);
      field(record,"deadline",type === "milestone" ? "Prazo do marco" : "Prazo para resolver pendências","datetime-local",true);
      if (type === "milestone") {
        field(record,"name","Marco","text",true);
        field(record,"area","Área","text",true);
        field(record,"criterion","Critério de conclusão","textarea",true);
        field(record,"actual","Entrega real","datetime-local");
      } else {
        for (const [key,label] of Object.entries(readinessFields)) field(record,key,label,"select",false,["Confirmado","Pendente","Bloqueado"]);
        field(record,"readyAt","Previsão de liberação","datetime-local");
        field(record,"remainingMinutes","Duração restante em minutos","number");
        field(record,"note","Pendências e próxima ação","textarea");
      }
    } else {
      field(record,"name","Assunto","text",true);
      field(record,"owner","Responsável","text",true);
      field(record,"deadline","Horário-limite","datetime-local",true);
      field(record,"status","Situação","select",true,["Aberta","Em análise","Aprovada","Recusada","Encerrada"]);
      field(record,"impactMinutes","Impacto em minutos","number");
      field(record,"cause","Causa","select",false,causes);
      field(record,"note","Decisão, ação ou lição para a próxima parada","textarea",true);
    }
    const controls = element("div",null,editor);
    const save = element("button","Salvar online",controls);
    save.type = "submit";
    button("Fechar",controls,()=>dialog.close());
    dialog.showModal();
  }

  async function saveRecord(event) {
    event.preventDefault();
    if (!isAdmin()) return;
    const values = Object.fromEntries(new FormData(editor));
    if (mode === "window" && values.finish <= values.start) {
      status.textContent = "O fim da janela precisa ser posterior ao início."; return;
    }
    for (const name of ["impactMinutes","remainingMinutes"]) {
      if (values[name] === "") delete values[name];
      else if (values[name] != null) values[name] = Number(values[name]);
    }
    const id = mode === "window" ? "shutdown-window" : mode === "readiness" ? "ready:" + values.activityId : editedId || crypto.randomUUID();
    const previous = records().find(item => item.id === id);
    if (mode === "milestone") values.baselineDeadline = previous?.baselineDeadline || previous?.deadline || values.deadline;
    const next = [...records().filter(item=>item.id !== id), {...values, id, type:mode, updatedAt:new Date().toISOString()}];
    const save = editor.querySelector("button[type=submit]");
    save.disabled = true;
    status.textContent = "Salvando...";
    try {
      await window.kaSetShutdownControl(next);
      dialog.close();
      byId("kaShutdownControlStatus").textContent = "Controle de turno salvo online.";
    } catch (error) {
      status.textContent = error.message || "Não foi possível salvar.";
    } finally {
      save.disabled = false;
    }
  }

  function init() {
    const header = document.querySelector("#view-dashboard .cc-command-header");
    if (!header || byId("kaShutdownControl")) return;
    root = document.createElement("details");
    root.id = "kaShutdownControl";
    root.className = "ka-shutdown-control no-print";
    element("summary","Controle de turno e retorno por área",root);
    const feedback = element("p","",root);
    feedback.id = "kaShutdownControlStatus";
    feedback.setAttribute("role","status");
    body = element("div",null,root);
    body.className = "ka-shutdown-grid";
    dialog = element("dialog",null,root);
    status = element("p","",dialog);
    status.setAttribute("role","status");
    editor = element("form",null,dialog);
    editor.addEventListener("submit",saveRecord);
    header.after(root);
    root.addEventListener("toggle",()=>{if(root.open) render();});
    window.addEventListener("ka:shutdown-state",()=>{if(root.open) render();});
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded",init);
  else init();
})();
