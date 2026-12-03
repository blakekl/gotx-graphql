import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { GraphQLModule } from '@nestjs/graphql';
import { ApolloDriver, ApolloDriverConfig } from '@nestjs/apollo';
import { join } from 'path';
import { DatabaseModule } from './database/database.module.js';
import { AppResolver } from './app.resolver.js';
import { GamesModule } from './games/games.module.js';
import { UsersModule } from './users/users.module.js';
import { NominationsModule } from './nominations/nominations.module.js';
import { CompletionsModule } from './completions/completions.module.js';
import { ThemesModule } from './themes/themes.module.js';
import { StatsModule } from './stats/stats.module.js';
import { HealthController } from './health.controller.js';
import { apiConfiguration } from './validation/api-configuration.js';
import { publicError } from './validation/public-errors.js';
import {
  queryBoundsPlugin,
  queryBoundsRule,
} from './validation/query-bounds.js';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      // Tests never load local secrets; injected process settings always win.
      ignoreEnvFile: process.env.NODE_ENV === 'test',
      envFilePath: process.env.NODE_ENV === 'local' ? '.env.local' : '.env',
    }),
    GraphQLModule.forRootAsync<ApolloDriverConfig>({
      driver: ApolloDriver,
      inject: [ConfigService],
      useFactory: (config: ConfigService) => {
        const settings = apiConfiguration(config);
        return {
          autoSchemaFile:
            config.get<string>('NODE_ENV') === 'local'
              ? join(process.cwd(), 'src/schema.gql')
              : true,
          sortSchema: true,
          graphiql: settings.developmentTools,
          introspection: settings.developmentTools,
          includeStacktraceInErrorResponses: false,
          formatError: publicError,
          allowBatchedHttpRequests: false,
          persistedQueries: false,
          parseOptions: { maxTokens: 4096 },
          maxRecursiveSelections: 4096,
          plugins: [queryBoundsPlugin(settings)],
          validationRules: [queryBoundsRule(settings)],
        };
      },
    }),
    DatabaseModule,
    GamesModule,
    UsersModule,
    NominationsModule,
    CompletionsModule,
    ThemesModule,
    StatsModule,
  ],
  providers: [AppResolver],
  controllers: [HealthController],
})
export class AppModule {}
