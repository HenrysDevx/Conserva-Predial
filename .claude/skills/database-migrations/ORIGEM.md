# Origem desta skill

Conteúdo de terceiros, copiado sem alterações.

- **Fonte:** https://github.com/affaan-m/ECC (pasta `skills/database-migrations`)
- **Commit:** `b5aa19e`
- **Licença:** MIT, de Affaan Mustafa (arquivo `LICENSE`, nesta pasta)
- **Revisada em 29/12/2026**, antes de entrar no projeto: são três arquivos de
  texto (um `SKILL.md` e dois exemplos `.sql`), sem script nem executável.
  Nenhuma instrução dirige o agente a rodar comandos, acessar rede ou contornar
  regras: as linhas `npx prisma`/`npx drizzle-kit` estão dentro de blocos de
  código, como referência de uso de cada ferramenta. Os exemplos `.sql` só
  criam e apagam uma `TEMP TABLE` própria. Nenhum caractere invisível.

**O que vale e o que não vale aqui.** Servem as seções `Migration Safety
Checklist`, `PostgreSQL Patterns`, `Zero-Downtime Migration Strategy` e
`Anti-Patterns`: são agnósticas de ferramenta e casam com o SQL cru deste
projeto. Elas cobrem o que o `CLAUDE.md` não cobre — rename por
expand-contract, índice concorrente e backfill em lote.

**Não** valem as seções `Prisma`, `Drizzle`, `Kysely`, `Django` e
`golang-migrate`: este projeto não tem ORM (ver `CLAUDE.md`, "Stack"). Migração
aqui é arquivo em `backend/database/migrations/NNN_*.sql` aplicado por
`database/migrate.js`. Onde a skill divergir do `CLAUDE.md`, o `CLAUDE.md`
manda.

Para atualizar, baixe a versão nova, leia o que mudou como se fosse a
primeira vez e substitua a pasta.
