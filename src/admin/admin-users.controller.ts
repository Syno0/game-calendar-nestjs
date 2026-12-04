import {
	Body,
	Controller,
	Param,
	Patch,
	UseGuards,
	UsePipes,
	ValidationPipe,
} from "@nestjs/common";
import { AuthGuard } from "@nestjs/passport";
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from "@nestjs/swagger";
import { AdminUsersService } from "./admin-users.service";
import { SetUserEmailNotificationsDto } from "./dto/admin-user-email.dto";

/**
 * Les gestes de /admin sur un compte. À part de `AdminStatsController`, qui
 * ne fait que lire.
 *
 * Utile quand quelqu'un demande par écrit à ne plus recevoir d'e-mails, ou
 * qu'une adresse rebondit chez Brevo.
 */
@ApiTags("Admin")
@Controller("admin/users")
@UseGuards(AuthGuard("admin-jwt"))
@UsePipes(new ValidationPipe({ whitelist: true, transform: true }))
@ApiBearerAuth("JWT-auth")
export class AdminUsersController {
	constructor(private readonly users: AdminUsersService) {}

	@Patch(":id/email")
	@ApiOperation({ summary: "Turn a user's email alerts on or off" })
	@ApiResponse({ status: 200, description: "The new setting" })
	@ApiResponse({ status: 404, description: "Unknown user" })
	setEmail(@Param("id") id: string, @Body() body: SetUserEmailNotificationsDto) {
		return this.users.setEmailNotifications(id, body.enabled);
	}
}
