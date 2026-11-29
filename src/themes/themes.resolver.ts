import { Args, Int, Query, Resolver } from '@nestjs/graphql';
import { PageArgs } from '../validation/pagination.js';
import {
  CalendarDatePipe,
  PositiveIntPipe,
} from '../validation/query-arguments.js';
import { CurrentWinner } from './dto/current-winner.model.js';
import {
  GotyThemeDetail,
  GotyThemeYearSummary,
} from './dto/goty-theme.model.js';
import { ThemeDetailEntry } from './dto/theme-detail.model.js';
import { ThemeWithStatus } from './dto/theme-status.model.js';
import { ThemeWinner } from './dto/theme-winner.model.js';
import { ThemesService } from './themes.service.js';
import { ThemeYearCategory } from './dto/theme-year-category.model.js';

@Resolver(() => GotyThemeYearSummary)
export class ThemesResolver {
  constructor(private readonly themesService: ThemesService) {}

  @Query(() => [ThemeYearCategory], { name: 'themeYearCategories' })
  async getThemeYearCategories(
    @Args('themeId', { type: () => Int }, PositiveIntPipe) themeId: number,
  ): Promise<ThemeYearCategory[]> {
    return this.themesService.findThemeYearCategories(themeId);
  }

  @Query(() => [ThemeWithStatus], { name: 'themesWithStatus' })
  async getThemesWithStatus(
    @Args() page: PageArgs,
  ): Promise<ThemeWithStatus[]> {
    return this.themesService.findThemesWithStatus(page);
  }

  @Query(() => [CurrentWinner], { name: 'currentWinners' })
  async getCurrentWinners(@Args() page: PageArgs): Promise<CurrentWinner[]> {
    return this.themesService.findCurrentWinners(page);
  }

  @Query(() => [ThemeDetailEntry], { name: 'themeDetailWithCategories' })
  async getThemeDetailWithCategories(
    @Args() page: PageArgs,
    @Args('themeId', { type: () => Int }, PositiveIntPipe) themeId: number,
  ): Promise<ThemeDetailEntry[]> {
    return this.themesService.findThemeDetailWithCategories(themeId, page);
  }

  @Query(() => [ThemeWinner], { name: 'themeWinners' })
  async getThemeWinners(
    @Args() page: PageArgs,
    @Args('themeId', { type: () => Int }, PositiveIntPipe) themeId: number,
  ): Promise<ThemeWinner[]> {
    return this.themesService.findThemeWinners(themeId, page);
  }

  @Query(() => [GotyThemeYearSummary], { name: 'gotyThemesByYear' })
  async getGotyThemesByYear(
    @Args() page: PageArgs,
  ): Promise<GotyThemeYearSummary[]> {
    return this.themesService.findGotyThemesByYear(page);
  }

  @Query(() => [GotyThemeDetail], { name: 'gotyThemesForYear' })
  async getGotyThemesForYear(
    @Args() page: PageArgs,
    @Args('creationDate', { type: () => String }, CalendarDatePipe)
    creationDate: string,
  ): Promise<GotyThemeDetail[]> {
    return this.themesService.findGotyThemesForYear(creationDate, page);
  }
}
