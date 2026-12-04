import {
	Body,
	Controller,
	Get,
	HttpCode,
	Post,
	UseGuards,
	UsePipes,
	ValidationPipe,
} from "@nestjs/common";
import { AuthGuard } from "@nestjs/passport";
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from "@nestjs/swagger";
import { BrevoClient } from "../notifications/email/brevo.client";
import { NotificationMailer } from "../notifications/email/notification-mailer.service";
import { AdminTestEmailDto } from "./dto/admin-test-email.dto";

/**
 * L'e-mail de test de /admin : le seul moyen d'éprouver Brevo en prod, où
 * le pied « DEV » de la page des likes n'existe pas.
 */
@ApiTags("Admin")
@Controller("admin/email")
@UseGuards(AuthGuard("admin-jwt"))
@UsePipes(new ValidationPipe({ whitelist: true, transform: true }))
@ApiBearerAuth("JWT-auth")
export class AdminEmailController {
	constructor(
		private readonly brevo: BrevoClient,
		private readonly mailer: NotificationMailer
	) {}

	@Get()
	@ApiOperation({ summary: "Where emails go, and what is left of today's quota" })
	status() {
		return this.brevo.status();
	}

	@Post("test")
	@HttpCode(200)
	@ApiOperation({ summary: "Send the alert email, filled from a user's likes, to the test mailbox" })
	@ApiResponse({ status: 200, description: "Accepted by Brevo" })
	@ApiResponse({ status: 400, description: "The user has no liked game" })
	@ApiResponse({ status: 404, description: "Unknown user" })
	@ApiResponse({ status: 502, description: "Brevo refused the email" })
	@ApiResponse({ status: 503, description: "No API key, or sending is paused" })
	sendTest(@Body() body: AdminTestEmailDto) {
		return this.mailer.adminTestEmail(body.userId);
	}
}
