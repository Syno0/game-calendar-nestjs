import { Injectable, NotFoundException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { PrismaService } from "../../prisma/prisma.service";
import { readUnsubscribeToken } from "./email-tokens";

export interface EmailSettings {
	/** Null : le fournisseur OAuth n'a pas donné d'adresse vérifiée, rien ne peut partir. */
	email: string | null;
	enabled: boolean;
	games: { igdbGameId: number; gameName: string; coverUrl: string | null; enabled: boolean }[];
}

export interface UnsubscribeStatus {
	scope: "all" | "game";
	subscribed: boolean;
	/** Le réglage général, que la page rappelle quand elle parle d'un seul jeu. */
	allEnabled: boolean;
	igdbGameId?: number;
	gameName?: string | null;
	coverUrl?: string | null;
	/** Faux si le jeu a été retiré des favoris depuis l'envoi. */
	tracked?: boolean;
}

/**
 * Les réglages des alertes par e-mail : depuis la page des favoris (session
 * de l'utilisateur), ou depuis un lien de désinscription (jeton signé, sans
 * session — on se désinscrit sans avoir à se connecter).
 */
@Injectable()
export class EmailPreferencesService {
	constructor(private readonly prisma: PrismaService) {}

	async settings(userId: string): Promise<EmailSettings> {
		const user = await this.prisma.user.findUnique({
			where: { id: userId },
			select: { email: true, emailNotifications: true },
		});
		if (!user) throw new NotFoundException();

		const favorites = await this.prisma.favorite.findMany({
			where: { userId },
			orderBy: { gameName: "asc" },
			select: { igdbGameId: true, gameName: true, coverUrl: true, emailNotifications: true },
		});

		return {
			email: user.email,
			enabled: user.emailNotifications,
			games: favorites.map(({ emailNotifications, ...game }) => ({
				...game,
				enabled: emailNotifications,
			})),
		};
	}

	async update(
		userId: string,
		changes: { enabled?: boolean; games?: { igdbGameId: number; enabled: boolean }[] }
	): Promise<EmailSettings> {
		const writes: Prisma.PrismaPromise<unknown>[] = [];

		if (changes.enabled !== undefined)
			writes.push(
				this.prisma.user.update({
					where: { id: userId },
					data: { emailNotifications: changes.enabled },
				})
			);

		// Deux requêtes au plus, quel que soit le nombre de jeux : « tout
		// couper » sur trois cents favoris ne doit pas en coûter trois cents.
		for (const enabled of [true, false]) {
			const ids = (changes.games ?? [])
				.filter((game) => game.enabled === enabled)
				.map((game) => game.igdbGameId);
			if (ids.length > 0)
				writes.push(
					this.prisma.favorite.updateMany({
						where: { userId, igdbGameId: { in: ids } },
						data: { emailNotifications: enabled },
					})
				);
		}

		if (writes.length > 0) await this.prisma.$transaction(writes);
		return this.settings(userId);
	}

	async unsubscribeStatus(token: string): Promise<UnsubscribeStatus> {
		const parsed = readUnsubscribeToken(token);
		// Même réponse pour un jeton faux et pour un compte supprimé depuis :
		// la page n'a pas à dire lequel des deux.
		if (!parsed) throw new NotFoundException("Invalid link");

		const user = await this.prisma.user.findUnique({
			where: { id: parsed.userId },
			select: { emailNotifications: true },
		});
		if (!user) throw new NotFoundException("Invalid link");

		if (parsed.scope === "all")
			return { scope: "all", subscribed: user.emailNotifications, allEnabled: user.emailNotifications };

		const igdbGameId = parsed.scope;
		const favorite = await this.prisma.favorite.findUnique({
			where: { userId_igdbGameId: { userId: parsed.userId, igdbGameId } },
			select: { gameName: true, coverUrl: true, emailNotifications: true },
		});
		// Retiré des favoris depuis l'envoi : la dernière notification garde
		// encore son nom, pour que la page dise de quel jeu il s'agit.
		const fallback = favorite
			? null
			: await this.prisma.notification.findFirst({
					where: { userId: parsed.userId, igdbGameId },
					orderBy: { createdAt: "desc" },
					select: { gameName: true, coverUrl: true },
				});

		return {
			scope: "game",
			igdbGameId,
			gameName: favorite?.gameName ?? fallback?.gameName ?? null,
			coverUrl: favorite?.coverUrl ?? fallback?.coverUrl ?? null,
			tracked: !!favorite,
			subscribed: !!favorite && favorite.emailNotifications,
			allEnabled: user.emailNotifications,
		};
	}

	/** Se désinscrire (`subscribe` faux, le défaut) ou revenir sur sa décision. */
	async applyUnsubscribe(token: string, subscribe = false): Promise<UnsubscribeStatus> {
		const parsed = readUnsubscribeToken(token);
		if (!parsed) throw new NotFoundException("Invalid link");

		if (parsed.scope === "all") {
			// `updateMany` : un compte supprimé depuis ne lève pas d'erreur, il
			// tombe sur le 404 de `unsubscribeStatus` juste après.
			await this.prisma.user.updateMany({
				where: { id: parsed.userId },
				data: { emailNotifications: subscribe },
			});
		} else {
			await this.prisma.favorite.updateMany({
				where: { userId: parsed.userId, igdbGameId: parsed.scope },
				data: { emailNotifications: subscribe },
			});
		}
		return this.unsubscribeStatus(token);
	}
}
