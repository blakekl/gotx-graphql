// Executable consumer examples: no client library, schema decorators or legacy
// SQLite DTOs. The supplied transport must reject GraphQL errors before returning
// data. These response shapes describe selected fields, not whole API objects.
export type Send = <T>(
  query: string,
  variables: Record<string, string | number>,
) => Promise<T>;

export interface ThemeView {
  themeYearCategories: {
    key: string;
    label: string;
    minYear: number | null;
    maxYear: number | null;
  }[];
  themeDetailWithCategories: {
    gameId: number;
    gameTitle: string;
    year: string | null;
    yearCategory: string;
    screenscraperId: string | null;
  }[];
  nominationCountByThemeByCategory: {
    themeId: number;
    category: string;
    count: number;
  }[];
}

export async function loadTheme(
  send: Send,
  themeId: number,
): Promise<ThemeView> {
  const result: ThemeView = {
    themeYearCategories: [],
    themeDetailWithCategories: [],
    nominationCountByThemeByCategory: [],
  };
  for (let offset = 0; offset <= 100000; offset += 100) {
    const page = await send<ThemeView>(
      `query Theme($themeId: Int!, $offset: Int!) {
    themeYearCategories(themeId: $themeId) { key label minYear maxYear }
    themeDetailWithCategories(themeId: $themeId, limit:100, offset:$offset) {
      gameId gameTitle year yearCategory screenscraperId
    }
    nominationCountByThemeByCategory(limit:100, offset:$offset) { themeId category count }
  }`,
      { themeId, offset },
    );
    result.themeYearCategories = page.themeYearCategories;
    result.themeDetailWithCategories.push(...page.themeDetailWithCategories);
    result.nominationCountByThemeByCategory.push(
      ...page.nominationCountByThemeByCategory,
    );
    if (
      page.themeDetailWithCategories.length < 100 &&
      page.nominationCountByThemeByCategory.length < 100
    )
      return result;
  }
  throw new Error('Complete dataset exceeds supported pagination range.');
}

// Render even empty buckets in server-defined display order. Match the theme ID,
// never the title, and do not duplicate year cutoffs in the consumer.
export function categoryRows(view: ThemeView, themeId: number) {
  return view.themeYearCategories.map(({ key, label }) => ({
    key,
    label,
    count:
      view.nominationCountByThemeByCategory.find(
        (row) => row.themeId === themeId && row.category === label,
      )?.count ?? 0,
  }));
}

export interface DashboardView {
  gamesByNomination: {
    id: number;
    screenscraperId: string | null;
    igdbId: string | null;
  }[];
  nominationSuccessPercentByUser: {
    id: number;
    earnedPoints: number;
    successRate: number;
  }[];
  gotyThemesForYear: {
    id: number;
    creationDate: string;
    winnerGameId: number | null;
  }[];
}

export async function loadDashboard(
  send: Send,
  nominationType: string,
  creationDate: string,
): Promise<DashboardView> {
  const result: DashboardView = {
    gamesByNomination: [],
    nominationSuccessPercentByUser: [],
    gotyThemesForYear: [],
  };
  for (let offset = 0; offset <= 100000; offset += 100) {
    const page = await send<DashboardView>(
      `query Dashboard($type: String!, $date: String!, $offset: Int!) {
    gamesByNomination(nominationType: $type, limit:100, offset:$offset) { id screenscraperId igdbId }
    nominationSuccessPercentByUser(limit:100, offset:$offset) { id earnedPoints successRate }
    gotyThemesForYear(creationDate: $date, limit:100, offset:$offset) { id creationDate winnerGameId }
  }`,
      { type: nominationType, date: creationDate, offset },
    );
    result.gamesByNomination.push(...page.gamesByNomination);
    result.nominationSuccessPercentByUser.push(
      ...page.nominationSuccessPercentByUser,
    );
    result.gotyThemesForYear.push(...page.gotyThemesForYear);
    if (
      page.gamesByNomination.length < 100 &&
      page.nominationSuccessPercentByUser.length < 100 &&
      page.gotyThemesForYear.length < 100
    )
      return result;
  }
  throw new Error('Complete dataset exceeds supported pagination range.');
}
