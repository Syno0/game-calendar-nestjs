import { Module, NestModule, MiddlewareConsumer } from "@nestjs/common";
import { CacheModule } from "@nestjs/cache-manager";
import { Keyv } from "keyv";
import { KeyvCacheableMemory } from "cacheable";
import { AppController } from "./app.controller";
import { AppService } from "./app.service";
import { ConfigModule } from "@nestjs/config";
import { AdminModule } from "./admin/admin.module";
import { AuthModule } from "./auth/auth.module";
import { IgdbModule } from "./clients/igdb.module";
import { PrismaModule } from "./prisma/prisma.module";
import { RawgModule } from "./rawg/rawg.module";
import { UserAuthModule } from "./user-auth/user-auth.module";
import { FavoritesModule } from "./favorites/favorites.module";
import { NotificationsModule } from "./notifications/notifications.module";
import { LoggerMiddleware } from "./common/middlewares/logger.middleware";

@Module({
	imports: [
		ConfigModule.forRoot(),
		CacheModule.registerAsync({
			isGlobal: true,
			useFactory: () => ({
				stores: [
					new Keyv({
						store: new KeyvCacheableMemory({
							ttl: process.env.CACHE_TTL
								? parseInt(process.env.CACHE_TTL)
								: 3600000,
							lruSize: 100,
						}),
					}),
				],
			}),
		}),
		PrismaModule,
		RawgModule,
		AuthModule,
		AdminModule,
		UserAuthModule,
		FavoritesModule,
		NotificationsModule,
		IgdbModule,
	],
	controllers: [AppController],
	providers: [AppService],
})
export class AppModule implements NestModule {
	configure(consumer: MiddlewareConsumer) {
		consumer.apply(LoggerMiddleware).forRoutes("*");
	}
}
