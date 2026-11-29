import { ArgsType, Field, Int } from '@nestjs/graphql';
import { GraphQLError } from 'graphql';

export const DEFAULT_LIMIT = 100;
export const MAX_LIMIT = 500;
export const MAX_OFFSET = 100000;

@ArgsType()
export class PageArgs {
  @Field(() => Int, { nullable: true, defaultValue: DEFAULT_LIMIT })
  limit?: number | null;

  @Field(() => Int, { nullable: true, defaultValue: 0 })
  offset?: number | null;
}

export function pageValues(page: PageArgs = {}): [number, number] {
  const limit = page.limit ?? DEFAULT_LIMIT;
  const offset = page.offset ?? 0;
  if (
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > MAX_LIMIT ||
    !Number.isInteger(offset) ||
    offset < 0 ||
    offset > MAX_OFFSET
  ) {
    throw new GraphQLError('Pagination is outside supported bounds.', {
      extensions: { code: 'BAD_USER_INPUT' },
    });
  }
  return [limit, offset];
}

// Append only to the final ordered SELECT, after aggregation/window functions.
// The caller owns SQL; all page values remain parameters, never interpolation.
export function pagedQuery(
  sql: string,
  params: unknown[] = [],
  page: PageArgs = {},
) {
  return {
    text: `${sql.trim().replace(/;$/, '')} LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    values: [...params, ...pageValues(page)],
  };
}
