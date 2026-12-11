import {
	BadGatewayException,
	BadRequestException,
	Injectable,
	Logger,
	NotFoundException,
	ServiceUnavailableException,
} from "@nestjs/common";
import { createHash } from "crypto";
import { PrismaService } from "../../prisma/prisma.service";
import { sampleNotifications } from "../notification-samples";
import { BrevoClient, OutgoingEmail, SendResult, TEST_RECIPIENT } from "./brevo.client";
import { EmailItem, renderAlertEmail, sentByEmail, supersededByRelease } from "./email-template";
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
 * vérifié), si son type reste dans la cloche (`sentByEmail`), ou si un « Out
 * today » du même jeu la rend inutile dans le message (`supersededByRelease`).
 * Le réglage est relu au moment d'envoyer, pas à la création de la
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
				const eligible = group.filter(
					(row) =>
						sentByEmail(row) &&
						!!user.email &&
						user.emailNotifications &&
						gameWanted.get(`${userId}:${row.igdbGameId}`) === true
				);
				const superseded = supersededByRelease(eligible);
				const wanted = eligible.filter((row) => !superseded.includes(row));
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
		const { user, email } = await this.sampleEmail(
			userId,
			"Track at least one game first",
			now
		);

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

	/**
	 * L'e-mail de test de /admin, là où `DEV_TOOLS` n'existe pas : le même que
	 * `testEmail`, construit sur les likes d'un inscrit, mais **toujours** vers
	 * la boîte de test, quel que soit `TEST_EMAIL`. Ses dates sont inventées :
	 * il n'a rien à faire chez la personne dont il emprunte les likes — qui
	 * n'a d'ailleurs pas besoin d'adresse pour servir.
	 *
	 * Comme `testEmail` : ni espacement de 6 h ni `lastEmailAt`, pour qu'un
	 * essai ne retarde pas la prochaine vraie alerte de l'inscrit ; le plafond
	 * du jour, lui, compte. Les échecs sont des erreurs HTTP, que le BFF relaie
	 * telles quelles à /admin.
	 */
	async adminTestEmail(userId: string, now = new Date()) {
		const { user, email } = await this.sampleEmail(
			userId,
			"Cet inscrit n'a aucun jeu liké : rien pour remplir l'e-mail.",
			now
		);
		if (!this.brevo.configured)
			throw new ServiceUnavailableException("BREVO_API_KEY absente : rien ne peut partir.");

		const subject = `[TEST · ${user.displayName}] ${email.subject}`;
		const result = await this.brevo.send({
			...email,
			// Adressé d'emblée à la boîte de test : `redirectForTest` le laisse
			// alors passer tel quel, sans second préfixe.
			to: { email: TEST_RECIPIENT, name: user.displayName.slice(0, MAX_NAME_LENGTH) },
			subject,
			tags: ["notifications", "test"],
		});

		if (result === "rejected")
			throw new BadGatewayException("Brevo a refusé cet e-mail (voir le journal du NestJS).");
		if (result === "retry") {
			const until = this.brevo.pausedUntil;
			throw new ServiceUnavailableException(
				until
					? `Envoi suspendu jusqu'à ${until.toISOString().slice(11, 16)} UTC : plafond du jour atteint ou erreur de Brevo (voir le journal du NestJS).`
					: "Brevo n'a pas pu être joint (voir le journal du NestJS)."
			);
		}
		return { to: TEST_RECIPIENT, subject };
	}

	/** Les échantillons de la cloche mis en e-mail, sur les vrais likes du compte. */
	private async sampleEmail(userId: string, noFavorites: string, now: Date) {
		const user = await this.prisma.user.findUnique({
			where: { id: userId },
			select: { id: true, email: true, displayName: true, lastEmailAt: true },
		});
		if (!user) throw new NotFoundException("Unknown user");

		const favorites = await this.prisma.favorite.findMany({
			where: { userId },
			orderBy: { createdAt: "desc" },
			select: { igdbGameId: true, gameName: true, coverUrl: true },
		});
		if (favorites.length === 0) throw new BadRequestException(noFavorites);

		// Ce que la cloche montre, moins ce qui n'y part jamais par e-mail : l'essai
		// doit ressembler à ce que les inscrits reçoivent.
		const items = sampleNotifications(favorites, now).filter((item) => sentByEmail(item));
		// Sans adresse, le message se construit quand même : l'aperçu de
		// `testEmail` et l'essai de /admin n'en ont pas besoin.
		const email = this.compose({ ...user, email: user.email ?? "" }, items, now);
		return { user, email };
	}
}
