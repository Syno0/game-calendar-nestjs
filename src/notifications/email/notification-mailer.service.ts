import { BadRequestException, Injectable, Logger, NotFoundException } from "@nestjs/common";
import { createHash } from "crypto";
import { PrismaService } from "../../prisma/prisma.service";
import { sampleNotifications } from "../notification-samples";
import { BrevoClient, OutgoingEmail, SendResult, TEST_RECIPIENT } from "./brevo.client";
import { EmailItem, renderAlertEmail } from "./email-template";
import { unsubscribeToken } from "./email-tokens";

/**
 * Une notification qui n'a pas pu partir dans ce délai (quota, panne, envoi
 * espacé) ne part plus : un « Out tomorrow » reçu trois jours plus tard ferait
 * plus de tort que de bien. Elle reste dans la cloche.
 */
const PENDING_MAX_AGE_MS = 48 * 3600 * 1000;

/**
 * L'écart minimal entre deux e-mails à la même personne. Les passes sont
 * horaires : sans lui, deux reports annoncés à une heure d'écart feraient
 * deux messages. Ce qui arrive entre-temps attend et part groupé.
 */
const MIN_GAP_MS = 6 * 3600 * 1000;

/** Brevo plafonne le nom du destinataire comme celui de l'expéditeur. */
const MAX_NAME_LENGTH = 70;

/** Les adresses des liens : le site pour les pages, le BFF pour le désabonnement en un clic. */
export const mailUrls = () => ({
	site: (process.env.MAIL_SITE_URL || "https://gamecalendar.app").replace(/\/+$/, ""),
	bff: (process.env.MAIL_BFF_URL || "https://bff.gamecalendar.app").replace(/\/+$/, ""),
});

interface Recipient {
	id: string;
	email: string;
	displayName: string;
	lastEmailAt: Date | null;
}

export interface DispatchResult {
	sent: number;
	skipped: number;
	failed: number;
}

/**
 * Les notifications de la cloche, envoyées aussi par e-mail.
 *
 * Passe juste après celle des notifications : chaque ligne `pending` part dans
 * un seul message par compte, ou passe à `skipped` si la personne n'en veut
 * pas (alertes coupées, jeu exclu ou retiré des favoris, aucun e-mail
 * vérifié). Le réglage est relu au moment d'envoyer, pas à la création de la
 * notification : couper les e-mails à 10 h arrête aussi ce qui attendait.
 */
@Injectable()
export class NotificationMailer {
	private readonly logger = new Logger(NotificationMailer.name);
	private sending = false;

	constructor(
		private readonly prisma: PrismaService,
		private readonly brevo: BrevoClient
	) {}

	async dispatch(now = new Date()): Promise<DispatchResult> {
		const result: DispatchResult = { sent: 0, skipped: 0, failed: 0 };
		if (this.sending) return result;
		this.sending = true;

		try {
			const expired = await this.prisma.notification.updateMany({
				where: {
					emailStatus: "pending",
					createdAt: { lt: new Date(now.getTime() - PENDING_MAX_AGE_MS) },
				},
				data: { emailStatus: "skipped" },
			});
			result.skipped += expired.count;

			// Sans clé, les notifications attendent : posée dans les 48 h, elle
			// les enverra encore.
			if (!this.brevo.configured) return result;

			const rows = await this.prisma.notification.findMany({
				where: { emailStatus: "pending" },
				orderBy: [{ createdAt: "asc" }, { id: "asc" }],
				select: {
					id: true,
					userId: true,
					igdbGameId: true,
					gameName: true,
					coverUrl: true,
					type: true,
					data: true,
					user: {
						select: {
							email: true,
							displayName: true,
							emailNotifications: true,
							lastEmailAt: true,
						},
					},
				},
			});
			if (rows.length === 0) return result;

			const userIds = [...new Set(rows.map((row) => row.userId))];
			const favorites = await this.prisma.favorite.findMany({
				where: { userId: { in: userIds } },
				select: { userId: true, igdbGameId: true, emailNotifications: true },
			});
			const gameWanted = new Map(
				favorites.map((f) => [`${f.userId}:${f.igdbGameId}`, f.emailNotifications])
			);

			// Le plus ancien en attente d'abord : un quota atteint en cours de
			// route ne fait pas toujours attendre les mêmes.
			const byUser = new Map<string, typeof rows>();
			for (const row of rows) {
				const group = byUser.get(row.userId);
				if (group) group.push(row);
				else byUser.set(row.userId, [row]);
			}

			for (const [userId, group] of byUser) {
				const user = group[0].user;
				const wanted = group.filter(
					(row) =>
						!!user.email &&
						user.emailNotifications &&
						gameWanted.get(`${userId}:${row.igdbGameId}`) === true
				);
				const unwanted = group.filter((row) => !wanted.includes(row));

				if (unwanted.length > 0) {
					await this.mark(
						unwanted.map((row) => row.id),
						"skipped"
					);
					result.skipped += unwanted.length;
				}
				if (wanted.length === 0) continue;
				if (user.lastEmailAt && now.getTime() - user.lastEmailAt.getTime() < MIN_GAP_MS)
					continue;
				if (!this.brevo.available) break;

				const ids = wanted.map((row) => row.id);
				const recipient: Recipient = {
					id: userId,
					// Non nul : `wanted` est vide pour un compte sans e-mail.
					email: user.email as string,
					displayName: user.displayName,
					lastEmailAt: user.lastEmailAt,
				};
				const items = wanted.map((row) => ({
					...row,
					data: (row.data ?? {}) as Record<string, unknown>,
				}));
				const key = createHash("sha256").update(ids.join(",")).digest("hex").slice(0, 32);
				const status = await this.brevo.send(this.compose(recipient, items, now), key);

				if (status === "sent") {
					await this.prisma.$transaction([
						this.prisma.notification.updateMany({
							where: { id: { in: ids } },
							data: { emailStatus: "sent" },
						}),
						this.prisma.user.update({ where: { id: userId }, data: { lastEmailAt: now } }),
					]);
					result.sent += 1;
				} else if (status === "rejected") {
					await this.mark(ids, "failed");
					result.failed += ids.length;
				} else {
					// Quota, clé ou panne : la suite attendra la prochaine passe.
					break;
				}
			}

			if (result.sent > 0 || result.failed > 0)
				this.logger.log(`Emails: ${result.sent} sent, ${result.failed} notification(s) refused`);
			return result;
		} catch (error) {
			this.logger.error(`Email dispatch failed: ${(error as Error).message}`);
			return result;
		} finally {
			this.sending = false;
		}
	}

	private mark(ids: string[], emailStatus: "skipped" | "failed") {
		return this.prisma.notification.updateMany({ where: { id: { in: ids } }, data: { emailStatus } });
	}

	compose(recipient: Recipient, items: EmailItem[], now: Date): OutgoingEmail {
		const urls = mailUrls();
		const allToken = unsubscribeToken(recipient.id, "all");
		const rendered = renderAlertEmail(items, {
			siteUrl: urls.site,
			unsubscribeAllUrl: `${urls.site}/unsubscribe/${allToken}`,
			unsubscribeGameUrl: (igdbGameId) =>
				`${urls.site}/unsubscribe/${unsubscribeToken(recipient.id, igdbGameId)}`,
			firstEmail: !recipient.lastEmailAt,
			now,
		});

		return {
			to: { email: recipient.email, name: recipient.displayName.slice(0, MAX_NAME_LENGTH) },
			subject: rendered.subject,
			html: rendered.html,
			text: rendered.text,
			headers: {
				// RFC 8058 : Gmail et Yahoo l'exigent des expéditeurs réguliers, et
				// l'affichent en « Se désabonner » à côté de l'expéditeur. L'URL
				// vise le BFF, qui accepte le POST sans cookie ni en-tête maison —
				// c'est la messagerie qui l'envoie, pas le navigateur.
				"List-Unsubscribe": `<${urls.bff}/email/unsubscribe/${allToken}>`,
				"List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
			},
			tags: ["notifications"],
		};
	}

	// ─── Poste de développement ─────────────────────────────────────────────────

	/**
	 * L'e-mail que produiraient les échantillons de la cloche, sur les vrais
	 * favoris du compte (`DEV_TOOLS`). Rien n'est écrit en base ; l'envoi, s'il
	 * est demandé, compte quand même dans le plafond du jour.
	 */
	async testEmail(userId: string, send: boolean, now = new Date()) {
		const user = await this.prisma.user.findUnique({
			where: { id: userId },
			select: { id: true, email: true, displayName: true, lastEmailAt: true },
		});
		if (!user) throw new NotFoundException();

		const favorites = await this.prisma.favorite.findMany({
			where: { userId },
			orderBy: { createdAt: "desc" },
			select: { igdbGameId: true, gameName: true, coverUrl: true },
		});
		if (favorites.length === 0) throw new BadRequestException("Track at least one game first");

		const items = sampleNotifications(favorites, now);
		const recipient = { ...user, email: user.email ?? "" };
		const email = this.compose(recipient, items, now);

		let sent: SendResult | null = null;
		let reason: string | null = null;
		if (send) {
			if (!user.email) reason = "This account has no verified email address";
			else if (!this.brevo.configured) reason = "BREVO_API_KEY is not set";
			else {
				sent = await this.brevo.send(email);
				if (sent !== "sent") reason = `Brevo: ${sent} (see the NestJS log)`;
			}
		}

		return {
			// Où il part vraiment : en mode essai, le message « sent to … » ne
			// doit pas laisser croire que la boîte du compte l'a reçu.
			to: user.email && this.brevo.testMode ? TEST_RECIPIENT : user.email,
			subject: email.subject,
			html: email.html,
			text: email.text,
			sent: sent === "sent",
			reason,
		};
	}
}
