import {
	Body,
	Controller,
	Delete,
	Get,
	HttpCode,
	NotFoundException,
	Param,
	Post,
	Request,
	UseGuards,
	UsePipes,
	ValidationPipe,
} from "@nestjs/common";
import { AuthGuard } from "@nestjs/passport";
import { ApiExcludeEndpoint, ApiOperation, ApiResponse, ApiTags } from "@nestjs/swagger";
import { NotificationsService } from "./notifications.service";
import { MarkReadDto } from "./dto/mark-read.dto";

@ApiTags("Notifications")
@Controller("notifications")
@UseGuards(AuthGuard("user-jwt"))
// Scoped on purpose — see the note in user-auth.controller.ts.
@UsePipes(new ValidationPipe({ whitelist: true, transform: true }))
export class NotificationsController {
	constructor(private readonly notifications: NotificationsService) {}

	@Get()
	@ApiOperation({ summary: "The current user's latest notifications" })
	@ApiResponse({ status: 200, description: "{ items, unread }" })
	list(@Request() req) {
		return this.notifications.list(req.user.id);
	}

	@Get("unread-count")
	@ApiOperation({ summary: "How many notifications are unread" })
	@ApiResponse({ status: 200, description: "{ unread }" })
	unreadCount(@Request() req) {
		return this.notifications.unreadCount(req.user.id);
	}

	@Post("read")
	@HttpCode(200)
	@ApiOperation({ summary: "Mark notifications as read (all when no ids)" })
	@ApiResponse({ status: 200, description: "{ unread }" })
	markRead(@Request() req, @Body() body: MarkReadDto) {
		return this.notifications.markRead(req.user.id, body.ids);
	}

	/**
	 * Le bouton « Test » de la cloche, en local seulement. La variable n'existe
	 * que dans docker-compose.local.yml : partout ailleurs la route répond 404,
	 * comme si elle n'existait pas — le front, lui, ne montre le bouton que sous
	 * le serveur de dev de Vite.
	 */
	@Post("dev/samples")
	@ApiExcludeEndpoint()
	createSamples(@Request() req) {
		if (process.env.DEV_TOOLS !== "true") throw new NotFoundException();
		return this.notifications.createSamples(req.user.id);
	}

	@Delete()
	@HttpCode(204)
	@ApiOperation({ summary: "Remove all notifications from the bell (hidden, not deleted)" })
	@ApiResponse({ status: 204, description: "Cleared" })
	clear(@Request() req) {
		return this.notifications.clear(req.user.id);
	}

	@Delete(":id")
	@HttpCode(204)
	@ApiOperation({ summary: "Remove one notification from the bell (hidden, not deleted)" })
	@ApiResponse({ status: 204, description: "Removed (or already gone)" })
	remove(@Request() req, @Param("id") id: string) {
		return this.notifications.remove(req.user.id, id);
	}
}
