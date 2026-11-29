import { Args, Float, Query, Resolver } from '@nestjs/graphql';
import { NominationTypePipe } from '../validation/query-arguments.js';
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
import { StatsService } from './stats.service.js';
import { PageArgs } from '../validation/pagination.js';

@Resolver()
export class StatsResolver {
  constructor(private readonly statsService: StatsService) {}

  @Query(() => [GameCompletionStat], { name: 'mostCompletedGames' })
  async getMostCompletedGames(
    @Args() page: PageArgs,
    @Args(
      'nominationType',
      { type: () => String, nullable: true },
      NominationTypePipe,
    )
    nominationType?: string,
  ): Promise<GameCompletionStat[]> {
    return this.statsService.findMostCompletedGames(nominationType, page);
  }

  @Query(() => [GameCompletionStat], { name: 'newestCompletions' })
  async getNewestCompletions(
    @Args() page: PageArgs,
    @Args(
      'nominationType',
      { type: () => String, nullable: true },
      NominationTypePipe,
    )
    nominationType?: string,
  ): Promise<GameCompletionStat[]> {
    return this.statsService.findNewestCompletions(nominationType, page);
  }

  @Query(() => [GameNominationCountStat], { name: 'totalNomsBeforeWinByGame' })
  async getTotalNomsBeforeWinByGame(
    @Args() page: PageArgs,
  ): Promise<GameNominationCountStat[]> {
    return this.statsService.findTotalNomsBeforeWinByGame(page);
  }

  @Query(() => Float, { name: 'avgNominationsBeforeWin' })
  async getAvgNominationsBeforeWin(): Promise<number> {
    return this.statsService.findAvgNominationsBeforeWin();
  }

  @Query(() => [UserWinStat], { name: 'topNominationWinsByUser' })
  async getTopNominationWinsByUser(
    @Args() page: PageArgs,
  ): Promise<UserWinStat[]> {
    return this.statsService.findTopNominationWinsByUser(page);
  }

  @Query(() => [GameNominationCountStat], { name: 'mostNominatedGames' })
  async getMostNominatedGames(
    @Args() page: PageArgs,
    @Args('losersOnly', {
      type: () => Boolean,
      nullable: true,
      defaultValue: false,
    })
    losersOnly?: boolean,
  ): Promise<GameNominationCountStat[]> {
    return this.statsService.findMostNominatedGames(losersOnly, page);
  }

  @Query(() => [ThemeTimeToBeatStat], { name: 'avgTimeToBeatByMonth' })
  async getAvgTimeToBeatByMonth(
    @Args() page: PageArgs,
  ): Promise<ThemeTimeToBeatStat[]> {
    return this.statsService.findTimeToBeatByMonth('avg', page);
  }

  @Query(() => [ThemeTimeToBeatStat], { name: 'totalTimeToBeatByMonth' })
  async getTotalTimeToBeatByMonth(
    @Args() page: PageArgs,
  ): Promise<ThemeTimeToBeatStat[]> {
    return this.statsService.findTimeToBeatByMonth('total', page);
  }

  @Query(() => [ThemeTimeToBeatStat], { name: 'longestMonthsByAvgTimeToBeat' })
  async getLongestMonthsByAvgTimeToBeat(
    @Args() page: PageArgs,
  ): Promise<ThemeTimeToBeatStat[]> {
    return this.statsService.findTimeToBeatByMonth('longest', page);
  }

  @Query(() => [ThemeTimeToBeatStat], { name: 'shortestMonthsByAvgTimeToBeat' })
  async getShortestMonthsByAvgTimeToBeat(
    @Args() page: PageArgs,
  ): Promise<ThemeTimeToBeatStat[]> {
    return this.statsService.findTimeToBeatByMonth('shortest', page);
  }

  @Query(() => [UserNominationCountStat], { name: 'mostNominatedGamesByUser' })
  async getMostNominatedGamesByUser(
    @Args() page: PageArgs,
  ): Promise<UserNominationCountStat[]> {
    return this.statsService.findMostNominatedGamesByUser(page);
  }

  @Query(() => [GameNominationCompletionStat], {
    name: 'completionsCountByGame',
  })
  async getCompletionsCountByGame(
    @Args() page: PageArgs,
  ): Promise<GameNominationCompletionStat[]> {
    return this.statsService.findCompletionsCountByGame(page);
  }

  @Query(() => [UserNominationSuccessStat], {
    name: 'nominationSuccessPercentByUser',
  })
  async getNominationSuccessPercentByUser(
    @Args() page: PageArgs,
  ): Promise<UserNominationSuccessStat[]> {
    return this.statsService.findNominationSuccessPercentByUser(page);
  }

  @Query(() => [ThemeCategoryCountStat], {
    name: 'nominationCountByThemeByCategory',
  })
  async getNominationCountByThemeByCategory(
    @Args() page: PageArgs,
  ): Promise<ThemeCategoryCountStat[]> {
    return this.statsService.findNominationCountByThemeByCategory(page);
  }
}
