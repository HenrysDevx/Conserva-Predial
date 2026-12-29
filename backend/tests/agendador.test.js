const request = require('supertest');
const app = require('../src/app');
const pool = require('../src/config/db');
const atrasosService = require('../src/services/atrasos.service');
const execucoes = require('../src/services/execucoes.service');
const { ipDaSuite } = require('./apoio/ip');

const IP = ipDaSuite(__filename);
const SEGREDO = 'segredo-do-agendador-saude';
process.env.CRON_SECRET = SEGREDO;

let gestor;
let tecnico;

async function pessoa(perfil) {
  const email = `${perfil}_agenda_${Date.now()}_${Math.random().toString(36).slice(2)}@exemplo.com`;
  await request(app).post('/auth/registrar').send({ nome: `Agenda ${perfil}`, email, senha: 'senha-teste-123' });
  await pool.query('UPDATE usuario SET perfil = $1 WHERE email = $2', [perfil, email]);
  const login = await request(app).post('/auth/login').set('X-Real-IP', IP).send({ email, senha: 'senha-teste-123' });
  return login.body.token;
}

const situacaoDe = (lista, tarefa) => lista.find((t) => t.tarefa === tarefa);

beforeAll(async () => {
  [gestor, tecnico] = await Promise.all([pessoa('gestor'), pessoa('tecnico')]);
});

afterAll(async () => {
  await pool.end();
});

describe('Registro das passagens do agendador', () => {
  it('cada chamada da tarefa fica registrada, com o que ela respondeu', async () => {
    const antes = await pool.query("SELECT max(id) AS id FROM execucao_tarefa WHERE tarefa = 'notificar-atrasos'");

    const resp = await request(app)
      .post('/tarefas/notificar-atrasos')
      .set('Authorization', `Bearer ${SEGREDO}`);
    expect(resp.status).toBe(200);

    const { rows } = await pool.query(
      "SELECT * FROM execucao_tarefa WHERE tarefa = 'notificar-atrasos' AND id > COALESCE($1, 0) ORDER BY id",
      [antes.rows[0].id]
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ sucesso: true, erro: null });
    expect(rows[0].terminada_em).not.toBeNull();
    expect(rows[0].resumo).toEqual(resp.body);
  });

  it('a falha também fica registrada, e a saúde passa a dizer "falhando"', async () => {
    const falha = jest
      .spyOn(atrasosService, 'notificarAtrasados')
      .mockRejectedValueOnce(new Error('banco caiu no meio'));
    const log = jest.spyOn(console, 'error').mockImplementation(() => {});

    try {
      const resp = await request(app)
        .post('/tarefas/notificar-atrasos')
        .set('Authorization', `Bearer ${SEGREDO}`);
      expect(resp.status).toBe(500);
    } finally {
      falha.mockRestore();
      log.mockRestore();
    }

    const situacao = situacaoDe(await execucoes.saude(), 'notificar-atrasos');
    expect(situacao.situacao).toBe('falhando');
    expect(situacao.ultimo_erro).toBe('banco caiu no meio');

    // A passagem seguinte, bem-sucedida, devolve a tarefa ao normal.
    await request(app).post('/tarefas/notificar-atrasos').set('Authorization', `Bearer ${SEGREDO}`);
    expect(situacaoDe(await execucoes.saude(), 'notificar-atrasos').situacao).toBe('ok');
  });

  it('sem passagem dentro da tolerância, a tarefa aparece como parada', async () => {
    await request(app).post('/tarefas/notificar-atrasos').set('Authorization', `Bearer ${SEGREDO}`);

    const daquiDuasHoras = new Date(Date.now() + 2 * 3_600_000);
    expect(situacaoDe(await execucoes.saude(daquiDuasHoras), 'notificar-atrasos').situacao).toBe('parada');

    // A preventiva roda uma vez por dia: duas horas sem ela é normal.
    await request(app).post('/tarefas/gerar-preventivas').set('Authorization', `Bearer ${SEGREDO}`);
    expect(situacaoDe(await execucoes.saude(daquiDuasHoras), 'gerar-preventivas').situacao).toBe('ok');
  });

  it('passagem que começou e nunca terminou (função morta no meio) conta como falha', async () => {
    await pool.query(
      "INSERT INTO execucao_tarefa (tarefa, iniciada_em) VALUES ('gerar-preventivas', now() - interval '20 minutes')"
    );
    // Garante que ela é a mais recente da tarefa.
    await pool.query(
      "UPDATE execucao_tarefa SET iniciada_em = now() - interval '30 minutes' WHERE tarefa = 'gerar-preventivas' AND terminada_em IS NOT NULL AND iniciada_em > now() - interval '20 minutes'"
    );
    expect(situacaoDe(await execucoes.saude(), 'gerar-preventivas').situacao).toBe('falhando');
    await pool.query("DELETE FROM execucao_tarefa WHERE tarefa = 'gerar-preventivas' AND terminada_em IS NULL");
  });

  it('tarefa que nunca rodou aparece como "nunca", não como saudável', async () => {
    await pool.query("DELETE FROM execucao_tarefa WHERE tarefa = 'gerar-preventivas'");
    expect(situacaoDe(await execucoes.saude(), 'gerar-preventivas').situacao).toBe('nunca');
  });
});

describe('Backup do banco visível no painel', () => {
  // De 29/11 a 28/12/2026, o backup falhou 29 vezes seguidas por falta dos dois segredos
  // e não produziu artefato nenhum. O GitHub avisava; o aviso não chegava a quem abre o
  // painel. Estes testes prendem a visibilidade, não o backup: quem faz o backup é o
  // workflow, e o que se prova aqui é que a ausência dele aparece.
  const limpar = () => pool.query("DELETE FROM execucao_tarefa WHERE tarefa = 'backup-do-banco'");

  beforeEach(limpar);
  afterAll(limpar);

  it('sem nenhum backup registrado, a tarefa aparece como "nunca" — a situação de 29/11 a 28/12', async () => {
    const situacao = situacaoDe(await execucoes.saude(), 'backup-do-banco');
    expect(situacao.situacao).toBe('nunca');
    // E não "ok": tarefa sem notícia nenhuma não pode passar por saudável, senão o
    // painel ficaria verde durante um mês inteiro sem backup, que foi o que aconteceu.
    expect(situacao.situacao).not.toBe('ok');
  });

  it('o aviso do GitHub registra o backup e a tarefa fica saudável', async () => {
    const resp = await request(app)
      .post('/tarefas/backup-concluido')
      .set('Authorization', `Bearer ${SEGREDO}`)
      .send({ execucao: 42, bytes: 18832 });
    expect(resp.status).toBe(200);

    const { rows } = await pool.query("SELECT * FROM execucao_tarefa WHERE tarefa = 'backup-do-banco'");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ sucesso: true, erro: null });
    expect(rows[0].terminada_em).not.toBeNull();
    expect(rows[0].resumo).toEqual({ execucao: 42, bytes: 18832 });

    expect(situacaoDe(await execucoes.saude(), 'backup-do-banco').situacao).toBe('ok');
  });

  it('uma noite perdida passa; duas acendem a faixa', async () => {
    await request(app)
      .post('/tarefas/backup-concluido')
      .set('Authorization', `Bearer ${SEGREDO}`)
      .send({ execucao: 1, bytes: 1 });

    // O backup corre às 03h23 e a conferência diária é às 07h41: uma noite perdida
    // deixa o último sucesso com cerca de 28 h. Com tolerância de 48 h isso ainda passa,
    // porque a execução agendada do GitHub atrasa sozinha sob carga.
    const umaNoite = new Date(Date.now() + 28 * 3_600_000);
    expect(situacaoDe(await execucoes.saude(umaNoite), 'backup-do-banco').situacao).toBe('ok');

    const duasNoites = new Date(Date.now() + 52 * 3_600_000);
    expect(situacaoDe(await execucoes.saude(duasNoites), 'backup-do-banco').situacao).toBe('parada');
  });

  it('não registra backup sem o segredo do agendador', async () => {
    expect((await request(app).post('/tarefas/backup-concluido').send({ execucao: 1 })).status).toBe(401);
    expect(
      (await request(app).post('/tarefas/backup-concluido').set('Authorization', 'Bearer errado').send({ execucao: 1 }))
        .status
    ).toBe(401);
    expect(await pool.query("SELECT count(*) FROM execucao_tarefa WHERE tarefa = 'backup-do-banco'")).toMatchObject({
      rows: [{ count: '0' }],
    });
  });

  it('corpo malformado é 4xx, nunca 500', async () => {
    for (const corpo of [{ execucao: 'ontem' }, { bytes: 1.5 }, { execucao: -3 }]) {
      const resp = await request(app)
        .post('/tarefas/backup-concluido')
        .set('Authorization', `Bearer ${SEGREDO}`)
        .send(corpo);
      expect(resp.status).toBeGreaterThanOrEqual(400);
      expect(resp.status).toBeLessThan(500);
    }
  });
});

describe('GET /operacao/agendador', () => {
  it('a gestão vê a situação das tarefas', async () => {
    const resp = await request(app).get('/operacao/agendador').set('Authorization', `Bearer ${gestor}`);
    expect(resp.status).toBe(200);
    expect(resp.body.tarefas.map((t) => t.tarefa).sort()).toEqual([
      'backup-do-banco',
      'conferir-email',
      'gerar-preventivas',
      'notificar-atrasos',
    ]);
  });

  it('não é do técnico, e não abre com o segredo do agendador', async () => {
    expect((await request(app).get('/operacao/agendador').set('Authorization', `Bearer ${tecnico}`)).status).toBe(403);
    expect((await request(app).get('/operacao/agendador').set('Authorization', `Bearer ${SEGREDO}`)).status).toBe(401);
  });
});
