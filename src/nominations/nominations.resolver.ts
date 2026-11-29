import { Args, Int, Query, Resolver } from '@nestjs/graphql';
import {
  NominationTypePipe,
  PositiveIntPipe,
} from '../validation/query-arguments.js';
import { Nomination } from './dto/nomination.model.js';
import { NominationDetail } from './dto/nomination-detail.model.js';
import { NominationsService } from './nominations.service.js';
import { PageArgs } from '../validation/pagination.js';

@Resolver(() => Nomination)
export class NominationsResolver {
  constructor(private readonly nominationsService: NominationsService) {}

  @Query(() => [Nomination], { name: 'nominations' })
  async getNominations(
    @Args() page: PageArgs,
    @Args(
      'nominationType',
      { type: () => String, nullable: true },
      NominationTypePipe,
    )
    nominationType?: string,
  ): Promise<Nomination[]> {
    return this.nominationsService.findAll(nominationType, page);
  }

  @Query(() => [NominationDetail], { name: 'nominationData' })
  async getNominationData(@Args() page: PageArgs): Promise<NominationDetail[]> {
    return this.nominationsService.findNominationData(page);
  }

  @Query(() => [NominationDetail], { name: 'nominationDataByGameId' })
  async getNominationDataByGameId(
    @Args() page: PageArgs,
    @Args('gameId', { type: () => Int }, PositiveIntPipe) gameId: number,
  ): Promise<NominationDetail[]> {
    return this.nominationsService.findNominationDataByGameId(gameId, page);
  }

  @Query(() => [NominationDetail], { name: 'nominationDataByUserId' })
  async getNominationDataByUserId(
    @Args() page: PageArgs,
    @Args('userId', { type: () => Int }, PositiveIntPipe) userId: number,
  ): Promise<NominationDetail[]> {
    return this.nominationsService.findNominationDataByUserId(userId, page);
  }
}
