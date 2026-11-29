import { ApolloServerPlugin } from '@apollo/server';
import {
  DocumentNode,
  GraphQLError,
  Kind,
  SelectionSetNode,
  visit,
  getNamedType,
  isListType,
  isNonNullType,
  isObjectType,
  isInterfaceType,
  GraphQLSchema,
  GraphQLOutputType,
  getArgumentValues,
  getVariableValues,
  ValidationRule,
} from 'graphql';
import { ApiConfiguration } from './api-configuration.js';
import { pageValues } from './pagination.js';

function exceeded(): never {
  throw new GraphQLError('Query exceeds supported bounds.', {
    extensions: { code: 'QUERY_LIMIT_EXCEEDED' },
  });
}

// Memoized fragment DAG accounting: repeated spreads are charged each time, but
// never expanded into an exponential AST. All definitions are metered before
// ordinary validation (including unused fragments/operations).
function documentBounds(document: DocumentNode, settings: ApiConfiguration) {
  // Standard introspection uses deep TypeRef fragments but cannot reach SQL.
  // It remains token/node/alias/lexical-depth bounded, and is never enabled in
  // production. Mixed business/introspection documents retain the normal depth.
  const operations = document.definitions.filter(
    (d) => d.kind === Kind.OPERATION_DEFINITION,
  );
  const introspectionOnly =
    settings.developmentTools &&
    operations.length > 0 &&
    operations.every((operation) =>
      operation.selectionSet.selections.every(
        (node) =>
          node.kind === Kind.FIELD &&
          ['__schema', '__type', '__typename'].includes(node.name.value),
      ),
    );
  const maxDepth = introspectionOnly ? 20 : settings.depth;
  let nesting = 0;
  visit(document, {
    SelectionSet: {
      enter() {
        if (++nesting > 32) exceeded();
      },
      leave() {
        nesting--;
      },
    },
  });
  const fragments = new Map(
    document.definitions
      .filter((d) => d.kind === Kind.FRAGMENT_DEFINITION)
      .map((d) => [d.name.value, d]),
  );
  const memo = new Map<
    string,
    { nodes: number; aliases: number; depth: number }
  >();
  const active = new Set<string>();
  const measure = (
    set: SelectionSetNode,
  ): { nodes: number; aliases: number; depth: number } => {
    let nodes = 0,
      aliases = 0,
      depth = 0;
    for (const node of set.selections) {
      let child = { nodes: 0, aliases: 0, depth: 0 };
      if (node.kind === Kind.FRAGMENT_SPREAD) {
        const name = node.name.value;
        if (active.has(name)) exceeded();
        const fragment = fragments.get(name);
        if (fragment) {
          if (!memo.has(name)) {
            active.add(name);
            memo.set(name, measure(fragment.selectionSet));
            active.delete(name);
          }
          child = memo.get(name)!;
        }
      } else if (node.selectionSet) child = measure(node.selectionSet);
      nodes += 1 + child.nodes;
      aliases +=
        (node.kind === Kind.FIELD && node.alias ? 1 : 0) + child.aliases;
      depth = Math.max(depth, child.depth + (node.kind === Kind.FIELD ? 1 : 0));
      if (nodes > 4096 || aliases > settings.aliases || depth > maxDepth)
        exceeded();
    }
    return { nodes, aliases, depth };
  };
  let total = 0;
  for (const definition of document.definitions) {
    if (
      definition.kind === Kind.OPERATION_DEFINITION ||
      definition.kind === Kind.FRAGMENT_DEFINITION
    ) {
      total += measure(definition.selectionSet).nodes;
      if (total > 4096) exceeded();
    }
  }
}

function listType(type: GraphQLOutputType): boolean {
  return isListType(isNonNullType(type) ? type.ofType : type);
}
export function queryBoundsRule(settings: ApiConfiguration): ValidationRule {
  return (context) => ({
    Document(document) {
      try {
        documentBounds(document, settings);
      } catch (error) {
        if (!(error instanceof GraphQLError)) throw error;
        context.reportError(error);
      }
      return false;
    },
  });
}
export function queryBoundsPlugin(
  settings: ApiConfiguration,
): ApolloServerPlugin {
  return {
    async requestDidStart() {
      return {
        async didResolveOperation(context) {
          // Cached documents still need request-dependent checks.
          documentBounds(context.document, settings);
          const operation = context.operation;
          if (!operation) return;
          const variables = getVariableValues(
            context.schema,
            operation.variableDefinitions ?? [],
            context.request.variables ?? {},
            { maxErrors: 1 },
          );
          if (variables.errors)
            throw new GraphQLError('Invalid query arguments.', {
              extensions: { code: 'BAD_USER_INPUT' },
            });
          const fragments = new Map(
            context.document.definitions
              .filter((d) => d.kind === Kind.FRAGMENT_DEFINITION)
              .map((d) => [d.name.value, d]),
          );
          const memo = new Map<string, number>();
          const calculate = (
            set: SelectionSetNode,
            parent: ReturnType<GraphQLSchema['getQueryType']>,
          ): number => {
            let cost = 0;
            for (const node of set.selections) {
              if (node.kind === Kind.FRAGMENT_SPREAD) {
                const key = `${parent?.name}:${node.name.value}`;
                if (!memo.has(key)) {
                  const fragment = fragments.get(node.name.value);
                  memo.set(
                    key,
                    fragment ? calculate(fragment.selectionSet, parent) : 0,
                  );
                }
                cost += memo.get(key)!;
              } else if (node.kind === Kind.INLINE_FRAGMENT)
                cost += calculate(node.selectionSet, parent);
              else {
                const field = parent?.getFields()[node.name.value];
                if (!field) {
                  cost++;
                  continue;
                }
                const args = getArgumentValues(field, node, variables.coerced);
                let cardinality = 1;
                if (listType(field.type)) {
                  if (field.args.some((arg) => arg.name === 'limit'))
                    cardinality = pageValues(args)[0];
                  else if (node.name.value === 'themeYearCategories')
                    cardinality = 4;
                  else cardinality = 1; // Stored metadata arrays are not DB row queries.
                }
                const named = getNamedType(field.type);
                const child =
                  node.selectionSet &&
                  (isObjectType(named) || isInterfaceType(named))
                    ? calculate(
                        node.selectionSet,
                        named as ReturnType<GraphQLSchema['getQueryType']>,
                      )
                    : 0;
                cost += 1 + cardinality * (child || 1);
              }
              if (cost > settings.complexity) exceeded();
            }
            return cost;
          };
          calculate(operation.selectionSet, context.schema.getQueryType());
        },
      };
    },
  };
}
