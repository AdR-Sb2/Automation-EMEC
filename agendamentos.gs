/**
 * AGENDAMENTOS - adicione como um arquivo novo no projeto do Apps Script.
 *
 * Propriedades do script (Configurações do projeto > Propriedades do script):
 *   GITHUB_TOKEN  token com permissão "Actions: Read and write" no repositório
 *   GITHUB_REPO   dono/repositorio
 *   GITHUB_REF    opcional (padrão: main)
 *
 * Depois, rode instalarAgendador() UMA vez pelo editor.
 */
const AG_PREFIXO = 'AG_';
const AG_FUSO = 'America/Sao_Paulo';
const AG_WORKFLOW = 'extrai.yml';

function instalarAgendador() {
  ScriptApp.getProjectTriggers()
    .filter(t => t.getHandlerFunction() === 'executarAgendamentos')
    .forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('executarAgendamentos').timeBased().everyMinutes(5).create();
}

/**
 * dados = {
 *   quando: '2026-12-29T07:30',   // data e hora de início (Brasília)
 *   inicio: '2026-12-01',         // primeiro dia a puxar
 *   fim:    '2026-12-15',         // opcional; vazio = só o dia "inicio"
 *   equipe: 'MANUTENÇÃO - BAIXADA 2',
 *   email:  ''                    // opcional
 * }
 */
function criarAgendamento(dados) {
  const quando = agData_(dados.quando, "yyyy-MM-dd'T'HH:mm", 'Data/hora de início');
  if (quando.getTime() <= Date.now()) throw new Error('Escolha uma data/hora no futuro.');

  const inicio = dados.inicio;
  const fim = dados.fim || inicio;
  agData_(inicio, 'yyyy-MM-dd', 'Data inicial');
  agData_(fim, 'yyyy-MM-dd', 'Data final');
  if (fim < inicio) throw new Error('A data final é anterior à inicial.');
  if (fim > dados.quando.slice(0, 10)) {
    throw new Error('O período termina depois do dia da execução.');
  }
  if (!dados.equipe) throw new Error('Informe a equipe.');

  const ag = {
    id: Utilities.getUuid(),
    quando: dados.quando,
    datas: inicio === fim ? inicio : inicio + ':' + fim,
    equipe: dados.equipe,
    email: dados.email || '',
    status: 'pendente',
    erro: ''
  };
  agSalvar_(ag);
  return ag;
}

function listarAgendamentos() {
  const props = PropertiesService.getScriptProperties().getProperties();
  return Object.keys(props)
    .filter(k => k.indexOf(AG_PREFIXO) === 0)
    .map(k => JSON.parse(props[k]))
    .sort((a, b) => a.quando.localeCompare(b.quando));
}

function cancelarAgendamento(id) {
  const trava = LockService.getScriptLock();
  trava.waitLock(30000);
  try {
    PropertiesService.getScriptProperties().deleteProperty(AG_PREFIXO + id);
  } finally {
    trava.releaseLock();
  }
}

/** Chamada pelo gatilho a cada 5 minutos. Dispara no máximo uma extração por vez. */
function executarAgendamentos() {
  const trava = LockService.getScriptLock();
  if (!trava.tryLock(1000)) return;
  try {
    agLimparAntigos_();
    const vencido = listarAgendamentos().find(a =>
      a.status === 'pendente' &&
      agData_(a.quando, "yyyy-MM-dd'T'HH:mm", 'quando').getTime() <= Date.now());
    if (!vencido) return;

    // O GitHub só guarda uma execução na fila; espera a atual terminar.
    if (agOcupado_()) return;

    try {
      agGitHub_('/actions/workflows/' + AG_WORKFLOW + '/dispatches', {
        method: 'post',
        contentType: 'application/json',
        payload: JSON.stringify({
          ref: PropertiesService.getScriptProperties().getProperty('GITHUB_REF') || 'main',
          inputs: { datas: vencido.datas, equipe: vencido.equipe, email: vencido.email }
        })
      });
      vencido.status = 'disparado';
    } catch (e) {
      vencido.status = 'erro';
      vencido.erro = String(e.message || e).slice(0, 300);
    }
    agSalvar_(vencido);
  } finally {
    trava.releaseLock();
  }
}

function agOcupado_() {
  const r = agGitHub_('/actions/workflows/' + AG_WORKFLOW + '/runs?per_page=20', { method: 'get' });
  return JSON.parse(r.getContentText()).workflow_runs.some(x => x.status !== 'completed');
}

function agGitHub_(caminho, opcoes) {
  const p = PropertiesService.getScriptProperties();
  const token = p.getProperty('GITHUB_TOKEN');
  const repo = p.getProperty('GITHUB_REPO');
  if (!token || !repo) throw new Error('Configure GITHUB_TOKEN e GITHUB_REPO.');
  opcoes.headers = { Authorization: 'Bearer ' + token, Accept: 'application/vnd.github+json' };
  opcoes.muteHttpExceptions = true;
  const r = UrlFetchApp.fetch('https://api.github.com/repos/' + repo + caminho, opcoes);
  if (r.getResponseCode() >= 300) {
    throw new Error('GitHub ' + r.getResponseCode() + ': ' + r.getContentText());
  }
  return r;
}

function agData_(texto, formato, rotulo) {
  const molde = formato.indexOf('T') >= 0 ? /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/ : /^\d{4}-\d{2}-\d{2}$/;
  if (!molde.test(texto || '')) throw new Error(rotulo + ' inválida.');
  return Utilities.parseDate(texto, AG_FUSO, formato);
}

function agSalvar_(ag) {
  PropertiesService.getScriptProperties().setProperty(AG_PREFIXO + ag.id, JSON.stringify(ag));
}

function agLimparAntigos_() {
  const limite = Utilities.formatDate(new Date(Date.now() - 30 * 864e5), AG_FUSO, "yyyy-MM-dd'T'HH:mm");
  listarAgendamentos()
    .filter(a => a.status !== 'pendente' && a.quando < limite)
    .forEach(a => PropertiesService.getScriptProperties().deleteProperty(AG_PREFIXO + a.id));
}
