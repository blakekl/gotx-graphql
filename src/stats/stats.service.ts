import { Injectable } from '@nestjs/common';
import { DatabaseService } from '../database/database.service.js';
import { PUBLICATION_CTES } from '../database/publication.sql.js';
import { YEAR_CATEGORY_SQL } from '../themes/year-categories.js';
import { PageArgs } from '../validation/pagination.js';
import {
  GameCompletionStat,
  GameNominationCompletionStat,
  GameNominationCountStat,
  ThemeCategoryCountStat,
  ThemeTimeToBeatStat,
  UserNominationCountStat,
  UserNominationSuccessStat,
  UserWinStat,
} from './dto/stats.models.js';

const COALESCED_TITLE = `
  COALESCE(
    g.title_world,
    g.title_usa,
    g.title_eu,
    g.title_jp,
    g.title_other,
    'Untitled'
  )
`;

const toOptionalInt = (
  val: number | string | null | undefined,
): number | undefined => {
  if (val === null || val === undefined) return undefined;
  const parsed = typeof val === 'number' ? val : Number(val);
  return Number.isNaN(parsed) ? undefined : parsed;
};

@Injectable()
export class StatsService {
  constructor(private readonly databaseService: DatabaseService) {}

  async findMostCompletedGames(
    nominationType?: string,
    page: PageArgs = {},
  ): Promise<GameCompletionStat[]> {
    const params: unknown[] = [];
    const whereClause = nominationType ? 'WHERE n.nomination_type = $1' : '';
    if (nominationType) {
      params.push(nominationType);
    }

    const sql = `
      WITH ${PUBLICATION_CTES}
      SELECT
        ${COALESCED_TITLE} AS title,
        COUNT(*)::int AS completions
      FROM public.games g
      INNER JOIN published_nominations n ON n.game_id = g.id
      INNER JOIN public.completions c ON c.nomination_id = n.id
      ${whereClause}
      GROUP BY g.id
      ORDER BY completions DESC, title ASC, g.id ASC;
    `;

    const result = await this.databaseService.queryPage(sql, params, page);
    return result.rows.map((row) => ({
      title: row.title ?? 'Untitled',
      completions: Number(row.completions ?? 0),
    }));
  }

  async findNewestCompletions(
    nominationType?: string,
    page: PageArgs = {},
  ): Promise<GameCompletionStat[]> {
    const params: unknown[] = [];
    const whereClause = nominationType ? 'WHERE n.nomination_type = $1' : '';
    if (nominationType) {
      params.push(nominationType);
    }

    const sql = `
      WITH ${PUBLICATION_CTES}
      SELECT
        ${COALESCED_TITLE} AS title,
        COUNT(*)::int AS completions
      FROM public.completions c
      INNER JOIN published_nominations n ON c.nomination_id = n.id
      INNER JOIN public.games g ON n.game_id = g.id
      INNER JOIN published_themes t ON n.theme_id = t.id
      ${whereClause}
      GROUP BY n.id, g.id, t.creation_date
      ORDER BY t.creation_date DESC, title ASC, n.id ASC;
    `;

    const result = await this.databaseService.queryPage(sql, params, page);
    return result.rows.map((row) => ({
      title: row.title ?? 'Untitled',
      completions: Number(row.completions ?? 0),
    }));
  }

  async findTotalNomsBeforeWinByGame(
    page: PageArgs = {},
  ): Promise<GameNominationCountStat[]> {
    const sql = `
      WITH ${PUBLICATION_CTES}
      SELECT
        ${COALESCED_TITLE} AS title,
        COUNT(*)::int AS total
      FROM published_nominations n
      INNER JOIN public.games g ON n.game_id = g.id
      WHERE n.game_id IN (
        SELECT game_id
        FROM published_nominations
        WHERE winner = true AND nomination_type = 'gotm' AND game_id IS NOT NULL
      )
      GROUP BY g.id
      ORDER BY total DESC, title ASC, g.id ASC;
    `;

    const result = await this.databaseService.queryPage(sql, [], page);
    return result.rows.map((row) => ({
      title: row.title ?? 'Untitled',
      total: Number(row.total ?? 0),
    }));
  }

  async findAvgNominationsBeforeWin(): Promise<number> {
    const sql = `
      WITH ${PUBLICATION_CTES}
      SELECT COALESCE(AVG(total), 0)::float AS average
      FROM (
        SELECT COUNT(*) AS total
        FROM published_nominations n
        WHERE n.game_id IN (
          SELECT game_id
          FROM published_nominations
          WHERE winner = true AND nomination_type = 'gotm' AND game_id IS NOT NULL
        )
        GROUP BY n.game_id
      ) sub;
    `;

    const result = await this.databaseService.query(sql);
    return Number(result.rows[0]?.average ?? 0);
  }

  async findTopNominationWinsByUser(
    page: PageArgs = {},
  ): Promise<UserWinStat[]> {
    const sql = `
      WITH ${PUBLICATION_CTES}
      SELECT
        u.name,
        COUNT(*)::int AS wins
      FROM published_nominations n
      INNER JOIN public.users u ON n.user_id = u.id
      WHERE n.nomination_type = 'gotm'
        AND n.winner = true
        AND n.user_id > 1
      GROUP BY u.id, u.name
      ORDER BY wins DESC, u.name ASC, u.id ASC;
    `;

    const result = await this.databaseService.queryPage(sql, [], page);
    return result.rows.map((row) => ({
      name: row.name,
      wins: Number(row.wins ?? 0),
    }));
  }

  async findMostNominatedGames(
    losersOnly = false,
    page: PageArgs = {},
  ): Promise<GameNominationCountStat[]> {
    const loserFilter = losersOnly
      ? `AND n.game_id NOT IN (
          SELECT game_id
          FROM published_nominations
          WHERE winner = true AND nomination_type = 'gotm' AND game_id IS NOT NULL
        )`
      : '';

    const sql = `
      WITH ${PUBLICATION_CTES}
      SELECT
        ${COALESCED_TITLE} AS title,
        COUNT(*)::int AS total
      FROM published_nominations n
      INNER JOIN public.games g ON n.game_id = g.id
      WHERE n.nomination_type = 'gotm'
        ${loserFilter}
      GROUP BY g.id
      ORDER BY total DESC, title ASC, g.id ASC;
    `;

    const result = await this.databaseService.queryPage(sql, [], page);
    return result.rows.map((row) => ({
      title: row.title ?? 'Untitled',
      total: Number(row.total ?? 0),
    }));
  }

  async findTimeToBeatByMonth(
    mode: 'avg' | 'total' | 'longest' | 'shortest',
    page: PageArgs = {},
  ): Promise<ThemeTimeToBeatStat[]> {
    const agg =
      mode === 'avg'
        ? 'AVG(g.time_to_beat)::float'
        : 'SUM(g.time_to_beat)::float';
    let orderBy = 't.creation_date DESC';
    if (mode === 'longest') orderBy = 'value DESC NULLS LAST';
    if (mode === 'shortest') orderBy = 'value ASC NULLS LAST';

    const sql = `
      WITH ${PUBLICATION_CTES}
      SELECT
        TO_CHAR(t.creation_date, 'YYYY-MM-DD') || ' - ' || t.title AS theme,
        ${agg} AS value
      FROM public.games g
      INNER JOIN published_nominations n ON g.id = n.game_id
      INNER JOIN published_themes t ON t.id = n.theme_id
      WHERE n.winner = true
        AND n.nomination_type = 'gotm'
      GROUP BY t.id, t.creation_date, t.title
      ORDER BY ${orderBy}, t.id ASC;
    `;

    const result = await this.databaseService.queryPage(sql, [], page);
    return result.rows.map((row) => ({
      theme: row.theme,
      value:
        row.value !== null && row.value !== undefined
          ? Number(row.value)
          : undefined,
    }));
  }

  async findMostNominatedGamesByUser(
    page: PageArgs = {},
  ): Promise<UserNominationCountStat[]> {
    const sql = `
      WITH ${PUBLICATION_CTES}
      SELECT
        u.name,
        COUNT(*)::int AS nominations
      FROM published_nominations n
      INNER JOIN public.users u ON n.user_id = u.id
      WHERE n.game_id IN (
        SELECT game_id
        FROM published_nominations
        WHERE nomination_type = 'gotm' AND game_id IS NOT NULL
      )
      AND n.user_id > 1
      GROUP BY u.id, u.name
      ORDER BY nominations DESC, u.name ASC, u.id ASC;
    `;

    const result = await this.databaseService.queryPage(sql, [], page);
    return result.rows.map((row) => ({
      name: row.name,
      nominations: Number(row.nominations ?? 0),
    }));
  }

  async findCompletionsCountByGame(
    page: PageArgs = {},
  ): Promise<GameNominationCompletionStat[]> {
    const sql = `
      WITH ${PUBLICATION_CTES}
      SELECT
        ${COALESCED_TITLE} AS title,
        COUNT(*)::int AS completions,
        n.theme_id,
        n.nomination_type
      FROM public.completions c
      INNER JOIN published_nominations n ON n.id = c.nomination_id
      INNER JOIN public.games g ON n.game_id = g.id
      GROUP BY n.id, g.id, n.theme_id, n.nomination_type
      ORDER BY n.theme_id DESC NULLS LAST, completions DESC, n.id ASC;
    `;

    const result = await this.databaseService.queryPage(sql, [], page);
    return result.rows.map((row) => ({
      title: row.title ?? 'Untitled',
      completions: Number(row.completions ?? 0),
      themeId: toOptionalInt(row.theme_id),
      nominationType: row.nomination_type,
    }));
  }

  async findNominationSuccessPercentByUser(
    page: PageArgs = {},
  ): Promise<UserNominationSuccessStat[]> {
    const sql = `
      WITH ${PUBLICATION_CTES}, aggregated AS (
        SELECT
          u.id,
          u.name,
          COALESCE(u.earned_points, 0)::float AS earned_points,
          COALESCE(
            100.0 * SUM(CASE WHEN n.winner THEN 1 ELSE 0 END) / NULLIF(COUNT(n.id), 0),
            0
          )::float AS success_rate,
          COUNT(n.id)::int AS nominations,
          COALESCE(SUM(CASE WHEN n.winner THEN 1 ELSE 0 END), 0)::int AS wins
        FROM public.users u
        LEFT JOIN published_nominations n
          ON u.id = n.user_id
          AND n.nomination_type = 'gotm'
        WHERE u.id > 1
        GROUP BY u.id, u.name, u.earned_points
      )
      SELECT
        RANK() OVER (ORDER BY earned_points DESC)::int AS rank,
        *
      FROM aggregated
      ORDER BY earned_points DESC, name ASC, id ASC;
    `;

    const result = await this.databaseService.queryPage(sql, [], page);
    return result.rows.map((row) => ({
      rank: Number(row.rank),
      id: Number(row.id),
      name: row.name,
      earnedPoints: Number(row.earned_points ?? 0),
      successRate: Number(row.success_rate ?? 0),
      nominations: Number(row.nominations ?? 0),
      wins: Number(row.wins ?? 0),
    }));
  }

  async findNominationCountByThemeByCategory(
    page: PageArgs = {},
  ): Promise<ThemeCategoryCountStat[]> {
    const sql = `
      WITH ${PUBLICATION_CTES}
      SELECT
        t.id AS theme_id,
        t.title,
        ${YEAR_CATEGORY_SQL} AS category,
        COUNT(*)::int AS count
      FROM published_themes t
      INNER JOIN published_nominations n ON t.id = n.theme_id
      INNER JOIN public.games g ON n.game_id = g.id
      WHERE t.nomination_type = 'gotm'
      GROUP BY t.id, t.title, t.creation_date, category
      ORDER BY t.creation_date DESC, category ASC, t.id ASC;
    `;

    const result = await this.databaseService.queryPage(sql, [], page);
    return result.rows.map((row) => ({
      themeId: Number(row.theme_id),
      title: row.title,
      category: row.category,
      count: Number(row.count ?? 0),
    }));
  }
}
