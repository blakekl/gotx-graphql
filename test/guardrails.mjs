import assert from 'node:assert/strict';
import { before, beforeEach, after, describe, it } from 'node:test';
import { startTestContext, remainingContainer } from './synthetic-postgres.mjs';
import { loadTheme, loadDashboard } from './public-operations.ts';

// Every unbounded list root, including rows whose visible values may tie.
const lists = {
  gamesByNomination: ['nominationType:"gotm"', 'id'],
  nominations: ['', 'id'],
  nominationData: ['', 'gameId'],
  nominationDataByGameId: ['gameId:1', 'gameId'],
  nominationDataByUserId: ['userId:2', 'gameId'],
  completionsByUserId: ['userId:2', 'id'],
  themesWithStatus: ['', 'id nominationCount winnerCount'],
  currentWinners: ['', 'gameId nominationCount'],
  themeDetailWithCategories: ['themeId:1', 'gameId'],
  themeWinners: ['themeId:1', 'gameId'],
  gotyThemesByYear: ['', 'creationDate themeCount totalWinners'],
  gotyThemesForYear: [
    'creationDate:"2026-01-01"',
    'id winnerGameId nominationCount winnerCount',
  ],
  mostCompletedGames: ['', 'title completions'],
  newestCompletions: ['', 'title completions'],
  totalNomsBeforeWinByGame: ['', 'title total'],
  topNominationWinsByUser: ['', 'name wins'],
  mostNominatedGames: ['', 'title total'],
  avgTimeToBeatByMonth: ['', 'theme value'],
  totalTimeToBeatByMonth: ['', 'theme value'],
  longestMonthsByAvgTimeToBeat: ['', 'theme value'],
  shortestMonthsByAvgTimeToBeat: ['', 'theme value'],
  mostNominatedGamesByUser: ['', 'name nominations'],
  completionsCountByGame: ['', 'title completions themeId'],
  nominationSuccessPercentByUser: ['', 'id rank nominations wins'],
  nominationCountByThemeByCategory: ['', 'themeId category count'],
};

async function seed(pool) {
  // Deliberately tied names/titles/dates with distinct identities; committed seeds
  // are visible to the separate SELECT-only application pool.
  await pool.query(`
    INSERT INTO users(id,name,earned_points) SELECT i,'member',1 FROM generate_series(2,123) i;
    INSERT INTO games(id,title_world,year,time_to_beat) SELECT i,'title','1990',10 FROM generate_series(1,122) i;
    INSERT INTO themes(id,title,creation_date,nomination_type)
      SELECT i,'theme',DATE '2026-01-01','gotm' FROM generate_series(1,122) i;
    INSERT INTO nominations(id,theme_id,game_id,user_id,nomination_type,winner)
      SELECT i,i,i,i+1,'gotm',true FROM generate_series(1,122) i;
    INSERT INTO nominations(id,theme_id,game_id,user_id,nomination_type,winner)
      SELECT 1000+i,1,i,2,'gotm',true FROM generate_series(1,122) i;
    INSERT INTO nominations(id,theme_id,game_id,user_id,nomination_type,winner)
      SELECT 2000+i,i,1,2,'gotm',false FROM generate_series(1,122) i;
    INSERT INTO nominations(id,theme_id,game_id,user_id,nomination_type,winner)
      SELECT 2500+i,122,i,2,'gotm',true FROM generate_series(1,122) i;
    INSERT INTO completions(id,nomination_id,user_id,completed_at)
      SELECT id,id,2,TIMESTAMP '2026-01-02' FROM nominations;
    INSERT INTO themes(id,title,creation_date,nomination_type)
      SELECT 3000+i,'annual',DATE '2026-01-01'+i,'goty' FROM generate_series(1,122) i;
    INSERT INTO nominations(id,theme_id,game_id,user_id,nomination_type,winner)
      SELECT id,id,1,2,'goty',true FROM themes WHERE id>3000;
    INSERT INTO themes(id,title,creation_date,nomination_type)
      SELECT 4000+i,'annual',DATE '2026-01-01','goty' FROM generate_series(1,122) i;
    INSERT INTO nominations(id,theme_id,game_id,user_id,nomination_type,winner)
      SELECT id,id,1,2,'goty',true FROM themes WHERE id>4000;
    INSERT INTO themes VALUES (9000,'private',NULL,DATE '2026-01-01','gotm');
    INSERT INTO nominations(id,theme_id,game_id,user_id,nomination_type,winner) VALUES (9000,9000,1,2,'gotm',false);
  `);
}

void describe('bounded public lists', () => {
  let context;
  before(async () => {
    context = await startTestContext({
      configuration: { API_RATE_LIMIT: '10000' },
    });
  });
  beforeEach(async () => {
    await context.reset();
  });
  after(async () => {
    await context.close();
    assert.equal(remainingContainer(context.containerId), '');
  });
  for (const [root, [args, selection]] of Object.entries(lists)) {
    void it(`${root} defaults to a page and reconstructs ordered final rows`, async () => {
      await seed(context.pool);
      const query = (page) =>
        `{ ${root}${args || page ? `(${[args, page].filter(Boolean).join(',')})` : ''} { ${selection} } }`;
      const first = await context.request(query(''));
      assert.equal(first.errors, undefined, JSON.stringify(first));
      assert.equal(first.data[root].length, 100);
      const whole = [];
      for (let offset = 0; ; offset += 500) {
        const page = await context.request(query(`limit:500,offset:${offset}`));
        assert.equal(page.errors, undefined, JSON.stringify(page));
        whole.push(...page.data[root]);
        if (page.data[root].length < 500) break;
      }
      assert.ok(whole.length > 100);
      const reconstructed = [];
      for (let offset = 0; offset < whole.length; offset += 37) {
        const page = await context.request(query(`limit:37,offset:${offset}`));
        assert.equal(page.errors, undefined, JSON.stringify(page));
        reconstructed.push(...page.data[root]);
      }
      assert.deepEqual(reconstructed, whole);
      assert.deepEqual(first.data[root], whole.slice(0, 100));
    });
  }
  void it('reconstructs typed theme and dashboard datasets beyond the default page', async () => {
    await seed(context.pool);
    const send = async (query, variables) => {
      const response = await context.request(query, variables);
      assert.equal(response.errors, undefined, JSON.stringify(response));
      return response.data;
    };
    const theme = await loadTheme(send, 1);
    const dashboard = await loadDashboard(send, 'gotm', '2026-01-01');
    assert.equal(dashboard.gamesByNomination.length, 122);
    assert.equal(dashboard.nominationSuccessPercentByUser.length, 122);
    assert.equal(dashboard.gotyThemesForYear.length, 122);
    const expected = await context.pool.query(
      'SELECT COUNT(*)::int AS count FROM nominations WHERE theme_id=1',
    );
    assert.equal(
      theme.themeDetailWithCategories.length,
      expected.rows[0].count,
    );
    assert.ok(theme.nominationCountByThemeByCategory.length > 100);
    assert.ok(!dashboard.gamesByNomination.some((row) => row.id === 9000));
  });
  void it('preserves complete annual category titles and the original summary document without nested paging', async () => {
    await context.pool.query(`
      INSERT INTO themes(id,title,creation_date,nomination_type)
        SELECT i,CASE WHEN i=5 THEN NULL ELSE 'category-'||(i%3)::text END,DATE '2026-01-01','goty' FROM generate_series(1,5) i;
      INSERT INTO nominations(id,theme_id,nomination_type,winner) SELECT id,id,'goty',true FROM themes;
      INSERT INTO themes VALUES (700,'private',NULL,DATE '2026-01-01','goty'),(701,'other-date',NULL,DATE '2026-01-02','goty');
      INSERT INTO nominations(id,theme_id,nomination_type,winner) VALUES (701,701,'goty',true);
    `);
    const initial = await context.request(
      '{ gotyThemesByYear { creationDate year themeCount totalWinners categoryTitles } }',
    );
    assert.equal(initial.errors, undefined, JSON.stringify(initial));
    const summary = initial.data.gotyThemesByYear.find(
      (row) => row.creationDate === '2026-01-01',
    );
    assert.deepEqual(summary.categoryTitles, [
      'category-0',
      'category-1',
      'category-2',
    ]);
    assert.equal(summary.themeCount, 5);
    assert.equal(summary.totalWinners, 5);
    const schema = await context.request(
      '{ __type(name:"GotyThemeYearSummary") { fields { name args { name } } } }',
    );
    assert.deepEqual(
      schema.data.__type.fields.find((field) => field.name === 'categoryTitles')
        .args,
      [],
    );
  });
});
