import { Module } from "@nestjs/common";
import { PassportModule } from "@nestjs/passport";
import { IgdbModule } from "../clients/igdb.module";
import { UserAuthModule } from "../user-auth/user-auth.module";
import { AppService } from "../app.service";
import { NotificationsController } from "./notifications.controller";
import { NotificationsService } from "./notifications.service";
import { BrevoClient } from "./email/brevo.client";
import { EmailPreferencesService } from "./email/email-preferences.service";
import { EmailSettingsController, EmailUnsubscribeController } from "./email/email.controller";
import { NotificationMailer } from "./email/notification-mailer.service";

// Même montage que FavoritesModule : `AppService` y est instancié une fois de
// plus, ce qui est sans conséquence — l'état partagé (cache IGDB, file RAWG)
// vit dans des modules globaux.
@Module({
	imports: [PassportModule, IgdbModule, UserAuthModule],
	controllers: [NotificationsController, EmailSettingsController, EmailUnsubscribeController],
	providers: [
		NotificationsService,
		AppService,
		BrevoClient,
		NotificationMailer,
		EmailPreferencesService,
	],
	// Pour l'e-mail de test de /admin : la même instance de `BrevoClient`,
	// sans quoi la pause posée après une erreur ne vaudrait que d'un côté.
	exports: [NotificationMailer, BrevoClient],
})
export class NotificationsModule {}
