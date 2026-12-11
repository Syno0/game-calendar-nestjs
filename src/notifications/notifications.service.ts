import {
	BadRequestException,
	Injectable,
	Logger,
	OnModuleDestroy,
	OnModuleInit,
} from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { PrismaService } from "../prisma/prisma.service";
import { AppService, DatePrecision } from "../app.service";
import {
	ANNOUNCEMENT_MEMORY_DAYS,
	GameSnapshot,
	notificationsFor,
	PastAnnouncement,
	repeatsAnnouncement,
	sameSnapshot,
	snapshotOf,
} from "./notification-rules";
import { sampleNotifications } from "./notification-samples";
import { NotificationMailer } from "./email/notification-mailer.service";

/** Le délai de la première passe après un démarrage, puis la cadence. */
const FIRST_RUN_MS = 2 * 60 * 1000;
const EVERY_MS = 3600 * 1000;

/**
 * `IgdbApi.getGamesByIds` demande tout en une requête plafonnée à 500 jeux, et
 * met en cache par ensemble d'identifiants : des paquets stables d'une passe à
 * l'autre retombent sur le cache de 24 h au lieu de repartir chez IGDB.
 */
const CHUNK = 200;

/**
 * La conservation des notifications : une cloche est un fil d'actualité, pas
 * une archive. Annoncé sur /privacy — changer ces valeurs, c'est changer le
 * texte des deux pages légales.
 */
export const NOTIFICATION_KEEP_DAYS = 90;
export const NOTIFICATION_KEEP_PER_USER = 100;

/** Ce que la cloche affiche d'un coup ; le reste attend la purge. */
const LIST_LIMIT = 50;

const DAY_MS = 86400 * 1000;

const NOTIFICATION_SELECT = {
	id: true,
	igdbGameId: true,
	gameName: true,
	coverUrl: true,
	type: true,
	data: true,
	createdAt: true,
	readAt: true,
} as const;

interface WatchRow {
	id: string;
	userId: string;
	igdbGameId: number;
	gameName: string;
	coverUrl: string | null;
	platformSlug: string | null;
	createdAt: Date;
	watchedAt: Date | null;
	watchedReleaseAt: Date | null;
	watchedDateLabel: string | null;
	watchedPrecision: string | null;
	watchedStatus: string | null;
	watchedMetacritic: number | null;
}

const beforeOf = (row: WatchRow): GameSnapshot => ({
	releaseAt: row.watchedReleaseAt,
	precision: (row.watchedPrecision as DatePrecision) ?? null,
	label: row.watchedDateLabel,
	status: row.watchedStatus,
	metacritic: row.watchedMetacritic,
});

const watchedColumns = (snapshot: GameSnapshot, now: Date) => ({
	watchedAt: now,
	watchedReleaseAt: snapshot.releaseAt,
	watchedDateLabel: snapshot.label,
	watchedPrecision: snapshot.precision,
	watchedStatus: snapshot.status,
	watchedMetacritic: snapshot.metacritic,
});

/**
 * Les notifications des jeux suivis.
 *
 * Une passe par heure compare chaque favori à ce qu'elle en avait vu la fois
 * précédente, et écrit ce qui a changé. Rien n'est calculé à l'ouverture de la
 * cloche : la lire ne coûte qu'une requête en base, et un changement survenu
 * pendant qu'on n'était pas là n'est pas perdu — il attend dans la table.
 *
 * La date comparée est celle que montre la page des favoris, calculée par le
 * même `getGamesByIds` (plateforme du favori, RAWG, forçages admin compris) :
 * une notification qui annoncerait autre chose que la carte ferait douter des
 * deux.
 */
@Injectable()
export class NotificationsService implements OnModuleInit, OnModuleDestroy {
	private readonly logger = new Logger(NotificationsService.name);
	private timers: NodeJS.Timeout[] = [];
	private running = false;

	constructor(
		private readonly prisma: PrismaService,
		private readonly appService: AppService,
		private readonly mailer: NotificationMailer
	) {}

	onModuleInit() {
		// `unref` : comme la purge des comptes, le minuteur ne doit pas retenir
		// node dans les tests et les scripts qui instancient le module.
		const first = setTimeout(() => this.tick(), FIRST_RUN_MS);
		const every = setInterval(() => this.tick(), EVERY_MS);
		first.unref();
		every.unref();
		this.timers = [first, every];
	}

	onModuleDestroy() {
		this.timers.forEach((timer) => clearTimeout(timer));
	}

	// ─── La passe ───────────────────────────────────────────────────────────────

	/**
	 * La passe, puis l'envoi des e-mails : dans cet ordre, pour qu'un
	 * changement parte dans l'heure où il a été vu. L'envoi tourne même si la
	 * passe a échoué — il écoule aussi ce que les passes précédentes ont
	 * laissé en attente (quota, panne de Brevo, envoi espacé).
	 */
	async tick(now = new Date()) {
		await this.runPass(now);
		await this.mailer.dispatch(now);
	}

	async runPass(now = new Date()): Promise<{ watched: number; created: number }> {
		// Une passe qui déborde de l'heure (IGDB lent) ne doit pas en croiser une
		// autre : elles liraient les mêmes références et écriraient deux fois.
		if (this.running) return { watched: 0, created: 0 };
		this.running = true;

		try {
			const favorites: WatchRow[] = await this.prisma.favorite.findMany({
				select: {
					id: true,
					userId: true,
					igdbGameId: true,
					gameName: true,
					coverUrl: true,
					platformSlug: true,
					createdAt: true,
					watchedAt: true,
					watchedReleaseAt: true,
					watchedDateLabel: true,
					watchedPrecision: true,
					watchedStatus: true,
					watchedMetacritic: true,
				},
			});

			const games = await this.loadGames(favorites);
			const announced = await this.loadAnnouncements(now);
			let created = 0;

			// Une transaction par utilisateur : un compte supprimé entre-temps ne
			// fait échouer que la sienne.
			for (const [userId, rows] of this.groupBy(favorites, (f) => f.userId)) {
				created += await this.applyUser(userId, rows, games, announced, now);
			}

			await this.purge(now);
			if (created > 0)
				this.logger.log(`${created} notification(s) for ${favorites.length} followed game(s)`);
			return { watched: favorites.length, created };
		} catch (error) {
			// IGDB ou la base indisponibles : rien n'a été réécrit, la passe
			// suivante verra les mêmes changements.
			this.logger.error(`Notification pass failed: ${error}`);
			return { watched: 0, created: 0 };
		} finally {
			this.running = false;
		}
	}

	/**
	 * Les jeux suivis, enrichis plateforme par plateforme : un même jeu suivi
	 * sur PC par l'un et sur Switch 2 par l'autre n'a pas la même date.
	 * La clé est `<plateforme>:<id>`.
	 */
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	private async loadGames(favorites: WatchRow[]): Promise<Map<string, any>> {
		const games = new Map();

		for (const [platform, rows] of this.groupBy(favorites, (f) => f.platformSlug ?? "")) {
			const ids = [...new Set(rows.map((row) => row.igdbGameId))].sort((a, b) => a - b);
			for (let i = 0; i < ids.length; i += CHUNK) {
				const chunk = ids.slice(i, i + CHUNK);
				const platformByGame = platform
					? new Map(chunk.map((id) => [id, platform]))
					: undefined;
				// En série : IGDB plafonne à quatre requêtes par seconde.
				const enriched = await this.appService.getGamesByIds(chunk, platformByGame);
				for (const game of enriched) games.set(`${platform}:${game.id}`, game);
			}
		}

		return games;
	}

	/**
	 * Les sorties déjà annoncées, par `<compte>:<jeu>`, retirées de la cloche
	 * comprises (voir `repeatsAnnouncement`).
	 */
	private async loadAnnouncements(now: Date): Promise<Map<string, PastAnnouncement[]>> {
		const rows = await this.prisma.notification.findMany({
			where: {
				type: { in: ["release_soon", "released"] },
				createdAt: { gte: new Date(now.getTime() - ANNOUNCEMENT_MEMORY_DAYS * DAY_MS) },
			},
			select: { userId: true, igdbGameId: true, type: true, data: true },
		});

		const announced = new Map<string, PastAnnouncement[]>();
		for (const row of rows) {
			const releaseAt = (row.data as { releaseAt?: unknown } | null)?.releaseAt;
			const key = `${row.userId}:${row.igdbGameId}`;
			const entry = {
				type: row.type,
				releaseAt: typeof releaseAt === "string" ? new Date(releaseAt) : null,
			};
			const list = announced.get(key);
			if (list) list.push(entry);
			else announced.set(key, [entry]);
		}
		return announced;
	}

	private async applyUser(
		userId: string,
		rows: WatchRow[],
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		games: Map<string, any>,
		announced: Map<string, PastAnnouncement[]>,
		now: Date
	): Promise<number> {
		const notifications: Prisma.NotificationCreateManyInput[] = [];
		const updates: Prisma.PrismaPromise<unknown>[] = [];

		for (const row of rows) {
			const game = games.get(`${row.platformSlug ?? ""}:${row.igdbGameId}`);
			// Absent de la réponse d'IGDB (jeu retiré, panne partielle) : on ne
			// touche pas à la référence, qui servira quand il reviendra.
			if (!game) continue;

			const after = snapshotOf(game);
			if (row.watchedAt) {
				const before = beforeOf(row);
				const past = announced.get(`${userId}:${row.igdbGameId}`) ?? [];
				for (const draft of notificationsFor(
					{ igdbGameId: row.igdbGameId, createdAt: row.createdAt, before },
					after,
					now
				)) {
					if (repeatsAnnouncement(draft, past)) continue;
					notifications.push({
						userId,
						igdbGameId: row.igdbGameId,
						gameName: game.name ?? row.gameName,
						coverUrl: game.cover?.url ?? row.coverUrl,
						type: draft.type,
						data: draft.data as Prisma.InputJsonValue,
						dedupeKey: draft.dedupeKey,
						createdAt: now,
					});
				}
				if (sameSnapshot(before, after)) continue;
			}

			updates.push(
				this.prisma.favorite.updateMany({
					// La plateforme dans le filtre : un favori reposté sur une
					// autre pendant la passe a perdu sa référence exprès (voir
					// `FavoritesService.add`), il ne faut pas lui rendre l'ancienne.
					where: { id: row.id, platformSlug: row.platformSlug },
					data: watchedColumns(after, now),
				})
			);
		}

		if (notifications.length === 0 && updates.length === 0) return 0;

		try {
			// Les notifications et la référence ensemble : écrire l'une sans
			// l'autre ferait perdre le changement, ou le signaler deux fois.
			const [inserted] = await this.prisma.$transaction([
				this.prisma.notification.createMany({
					data: notifications,
					skipDuplicates: true,
				}),
				...updates,
			]);
			return (inserted as Prisma.BatchPayload).count;
		} catch (error) {
			this.logger.warn(`Notifications skipped for one user: ${(error as Error).message}`);
			return 0;
		}
	}

	private async purge(now: Date) {
		await this.prisma.notification.deleteMany({
			where: { createdAt: { lt: new Date(now.getTime() - NOTIFICATION_KEEP_DAYS * DAY_MS) } },
		});
		// Le plafond par compte : un joueur qui suit trois cents jeux ne doit pas
		// faire grossir la table sans fin entre deux purges par l'âge.
		await this.prisma.$executeRaw`
			DELETE FROM "Notification" WHERE id IN (
				SELECT id FROM (
					SELECT id, row_number() OVER (
						PARTITION BY "userId" ORDER BY "createdAt" DESC, id DESC
					) AS rank
					FROM "Notification"
				) ranked
				WHERE rank > ${NOTIFICATION_KEEP_PER_USER}
			)`;
	}

	private groupBy<T, K>(items: T[], key: (item: T) => K): Map<K, T[]> {
		const groups = new Map<K, T[]>();
		for (const item of items) {
			const k = key(item);
			const group = groups.get(k);
			if (group) group.push(item);
			else groups.set(k, [item]);
		}
		return groups;
	}

	// ─── La cloche ──────────────────────────────────────────────────────────────

	async list(userId: string) {
		const [items, unread] = await Promise.all([
			this.prisma.notification.findMany({
				where: { userId, dismissedAt: null },
				orderBy: [{ createdAt: "desc" }, { id: "desc" }],
				take: LIST_LIMIT,
				select: NOTIFICATION_SELECT,
			}),
			this.countUnread(userId),
		]);
		return { items, unread };
	}

	async unreadCount(userId: string) {
		return { unread: await this.countUnread(userId) };
	}

	/** Toutes, ou seulement celles dont on donne l'identifiant. */
	async markRead(userId: string, ids?: string[]) {
		await this.prisma.notification.updateMany({
			where: { userId, readAt: null, ...(ids ? { id: { in: ids } } : {}) },
			data: { readAt: new Date() },
		});
		return this.unreadCount(userId);
	}

	async remove(userId: string, id: string) {
		// Filtré par compte : l'identifiant d'un autre ne touche à rien, et un
		// double clic ne lève pas d'erreur.
		await this.dismiss({ id, userId });
	}

	async clear(userId: string) {
		await this.dismiss({ userId });
	}

	/**
	 * Retirer de la cloche, c'est masquer et non effacer : la ligne garde la
	 * `dedupeKey` sans laquelle la passe suivante recréerait un « Out today »
	 * (voir `dismissedAt` dans schema.prisma). La purge l'emporte ensuite avec
	 * les autres.
	 */
	private async dismiss(where: Prisma.NotificationWhereInput) {
		const visible = { ...where, dismissedAt: null };
		await this.prisma.$transaction([
			// Retirée avant l'envoi, elle ne part pas par e-mail : c'était déjà le
			// cas quand on l'effaçait.
			this.prisma.notification.updateMany({
				where: { ...visible, emailStatus: "pending" },
				data: { emailStatus: "skipped" },
			}),
			this.prisma.notification.updateMany({ where: visible, data: { dismissedAt: new Date() } }),
		]);
	}

	// ─── Poste de développement ─────────────────────────────────────────────────

	/** Un échantillon de chaque notification sur les jeux suivis (`DEV_TOOLS`). */
	async createSamples(userId: string, now = new Date()) {
		const favorites = await this.prisma.favorite.findMany({
			where: { userId },
			orderBy: { createdAt: "desc" },
			select: { igdbGameId: true, gameName: true, coverUrl: true },
		});
		// Sans favori, il faudrait inventer des jeux : un clic sur la notification
		// ouvrirait alors une fiche inexistante.
		if (favorites.length === 0) throw new BadRequestException("Track at least one game first");

		const samples = sampleNotifications(favorites, now);
		await this.prisma.notification.createMany({
			data: samples.map((sample) => ({
				...sample,
				userId,
				data: sample.data as Prisma.InputJsonValue,
				// Des dates inventées ne partent jamais par e-mail : l'aperçu de
				// l'e-mail a sa propre route (`POST /email/dev/test`).
				emailStatus: "skipped",
			})),
		});
		return { created: samples.length, unread: await this.countUnread(userId) };
	}

	private countUnread(userId: string) {
		return this.prisma.notification.count({ where: { userId, readAt: null, dismissedAt: null } });
	}
}
