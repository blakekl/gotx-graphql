import { GraphQLFormattedError } from 'graphql';

const messages: Record<string, string> = {
  GRAPHQL_PARSE_FAILED: 'Invalid GraphQL syntax.',
  GRAPHQL_VALIDATION_FAILED: 'Invalid GraphQL request.',
  BAD_USER_INPUT: 'Invalid query arguments.',
  QUERY_LIMIT_EXCEEDED: 'Query exceeds supported bounds.',
  BAD_REQUEST: 'Invalid request.',
  RATE_LIMITED: 'Too many requests.',
  PAYLOAD_TOO_LARGE: 'Request exceeds supported bounds.',
  INTERNAL_SERVER_ERROR: 'Internal server error.',
};
const domainMessages = new Set([
  'ID must be a positive 32-bit integer.',
  'nominationType must be gotm, retro, rpg, goty or gotwoty.',
  'creationDate must be a real YYYY-MM-DD calendar date.',
  'Pagination is outside supported bounds.',
]);
export function publicError(
  error: GraphQLFormattedError,
): GraphQLFormattedError {
  const code =
    typeof error.extensions?.code === 'string' &&
    Object.hasOwn(messages, error.extensions.code)
      ? error.extensions.code
      : 'INTERNAL_SERVER_ERROR';
  const message =
    code === 'BAD_USER_INPUT' && domainMessages.has(error.message)
      ? error.message
      : messages[code];
  return { message, extensions: { code } };
}
