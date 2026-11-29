import { describe, expect, it, vi } from 'vitest';
import { loadDashboard, loadTheme, type Send } from './public-operations.js';

describe('complete consumer datasets', () => {
  it('drains each dashboard list before exposing a randomizer pool', async () => {
    const games = Array.from({ length: 225 }, (_, id) => ({
      id,
      screenscraperId: null,
      igdbId: null,
    }));
    const send = vi.fn(
      async (_query: string, variables: Record<string, string | number>) => ({
        gamesByNomination: games.slice(
          Number(variables.offset ?? 0),
          Number(variables.offset ?? 0) + 100,
        ),
        nominationSuccessPercentByUser: [],
        gotyThemesForYear: [],
      }),
    );
    const result = await loadDashboard(send as Send, 'gotm', '2026-01-01');
    expect(result.gamesByNomination).toEqual(games);
    expect(send).toHaveBeenCalledTimes(3);
  });
  it('drains theme detail and chart groups without losing fixed category metadata', async () => {
    const rows = Array.from({ length: 101 }, (_, gameId) => ({ gameId }));
    const metadata = [
      { key: 'UNKNOWN', label: 'Unknown', minYear: null, maxYear: null },
    ];
    const send = vi.fn(
      async (_query: string, variables: Record<string, string | number>) => ({
        themeYearCategories: metadata,
        themeDetailWithCategories: rows.slice(
          Number(variables.offset ?? 0),
          Number(variables.offset ?? 0) + 100,
        ),
        nominationCountByThemeByCategory: [],
      }),
    );
    const result = await loadTheme(send as Send, 1);
    expect(result.themeDetailWithCategories).toEqual(rows);
    expect(result.themeYearCategories).toEqual(metadata);
  });
  it('refuses to present an incomplete pool at the offset ceiling', async () => {
    const send = vi.fn(async () => ({
      gamesByNomination: Array.from({ length: 100 }, () => ({ id: 1 })),
      nominationSuccessPercentByUser: [],
      gotyThemesForYear: [],
    }));
    await expect(
      loadDashboard(send as Send, 'gotm', '2026-01-01'),
    ).rejects.toThrow('Complete dataset exceeds supported pagination range.');
  });
});
