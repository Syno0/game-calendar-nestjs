import {
	Body,
	Controller,
	Get,
	HttpCode,
	NotFoundException,
	Param,
	Patch,
	Post,
	Request,
	UseGuards,
	UsePipes,
	ValidationPipe,
} from "@nestjs/common";
import { AuthGuard } from "@nestjs/passport";
import {
	ApiBearerAuth,
	ApiExcludeEndpoint,
	ApiOperation,
	ApiResponse,
	ApiTags,
} from "@nestjs/swagger";
import { EmailPreferencesService } from "./email-preferences.service";
import { NotificationMailer } from "./notification-mailer.service";
import { TestEmailDto, UnsubscribeDto, UpdateEmailSettingsDto } from "./dto/email-settings.dto";

/** Les réglages de l'utilisateur connecté : sa session, comme pour ses favoris. */
@ApiTags("Email")
@Controller("email")
@UseGuards(AuthGuard("user-jwt"))
// Scoped on purpose — see the note in user-auth.controller.ts.
@UsePipes(new ValidationPipe({ whitelist: true, transform: true }))
export class EmailSettingsController {
	constructor(
		private readonly preferences: EmailPreferencesService,
		private readonly mailer: NotificationMailer
	) {}

	@Get("settings")
	@ApiOperation({ summary: "Email alert settings, global and per tracked game" })
	@ApiResponse({ status: 200, description: "{ email, enabled, games[] }" })
	settings(@Request() req) {
		return this.preferences.settings(req.user.id);
	}

	@Patch("settings")
	@ApiOperation({ summary: "Turn email alerts on or off, globally or per game" })
	@ApiResponse({ status: 200, description: "The updated settings" })
	update(@Request() req, @Body() body: UpdateEmailSettingsDto) {
		return this.preferences.update(req.user.id, body);
	}

	/**
	 * L'aperçu de l'e-mail, et son envoi d'essai, en local seulement : même
	 * garde que le bouton « Test » de la cloche (voir NotificationsController).
	 */
	@Post("dev/test")
	@HttpCode(200)
	@ApiExcludeEndpoint()
	test(@Request() req, @Body() body: TestEmailDto) {
		if (process.env.DEV_TOOLS !== "true") throw new NotFoundException();
		return this.mailer.testEmail(req.user.id, !!body.send);
	}
}

/**
 * Les liens de désinscription des e-mails. Pas de session : on doit pouvoir
 * se désinscrire depuis n'importe quelle messagerie, connecté ou non, et
 * c'est le jeton signé qui fait foi. Le BFF relaie avec son compte de service,
 * comme pour `/games`.
 */
@ApiTags("Email")
@Controller("email/unsubscribe")
@UseGuards(AuthGuard("jwt"))
@UsePipes(new ValidationPipe({ whitelist: true, transform: true }))
export class EmailUnsubscribeController {
	constructor(private readonly preferences: EmailPreferencesService) {}

	@Get(":token")
	@ApiBearerAuth("JWT-auth")
	@ApiOperation({ summary: "What an unsubscribe link applies to, and its current state" })
	@ApiResponse({ status: 200, description: "{ scope, subscribed, allEnabled, gameName? }" })
	@ApiResponse({ status: 404, description: "Invalid link" })
	status(@Param("token") token: string) {
		return this.preferences.unsubscribeStatus(token);
	}

	@Post(":token")
	@HttpCode(200)
	@ApiBearerAuth("JWT-auth")
	@ApiOperation({ summary: "Unsubscribe (or undo it with subscribe: true)" })
	@ApiResponse({ status: 200, description: "The new state" })
	@ApiResponse({ status: 404, description: "Invalid link" })
	apply(@Param("token") token: string, @Body() body: UnsubscribeDto) {
		return this.preferences.applyUnsubscribe(token, body.subscribe ?? false);
	}
}
