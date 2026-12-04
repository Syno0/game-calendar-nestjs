import { Injectable, Logger, NotFoundException } from "@nestjs/common";
import { randomBytes } from "crypto";
import { PrismaService } from "../prisma/prisma.service";
import { AppService, datePrecisionRank } from "../app.service";
import { CreateFavoriteDto } from "./dto/favorite.dto";
import { FavoritesImageService, ImageLayout } from "./favorites-image.service";

/**
 * 16 octets en base64url : assez large pour qu'un lien ne se devine pas et ne
 * s'énumère pas, assez court pour rester collable.
 */
const SHARE_TOKEN_BYTES = 16;

/** La marque affichée en tête de l'image partagée, à côté du logo. */
const SITE_URL = process.env.PUBLIC_SITE_URL || "gamecalendar.app";

@Injectable()
export class FavoritesService {
	private readonly logger = new Logger(FavoritesService.name);

	constructor(
		private readonly prisma: PrismaService,
		private readonly appService: AppService,
		private readonly imageService: FavoritesImageService
	) {}

	list(userId: string) {
		return this.prisma.favorite.findMany({
			where: { userId },
			orderBy: { createdAt: "desc" },
			select: {
				igdbGameId: true,
				gameName: true,
				coverUrl: true,
				platformSlug: true,
				createdAt: true,
			},
		});
	}

	add(userId: string, dto: CreateFavoriteDto) {
		const snapshot = {
			gameName: dto.name,
			coverUrl: dto.coverUrl ?? null,
			platformSlug: dto.platformSlug ?? null,
		};

		// Idempotent: re-favoriting simply refreshes the snapshot.
		return this.prisma.favorite.upsert({
			where: { userId_igdbGameId: { userId, igdbGameId: dto.igdbGameId } },
			create: { userId, igdbGameId: dto.igdbGameId, ...snapshot },
			// La plateforme a pu changer, et avec elle la ligne de date retenue :
			// la passe des notifications la prendrait pour un report. On efface
			// la référence, qu'elle reposera sans rien signaler.
			update: { ...snapshot, watchedAt: null },
			select: {
				igdbGameId: true,
				gameName: true,
				coverUrl: true,
				platformSlug: true,
				createdAt: true,
			},
		});
	}

	/**
	 * Combien d'utilisateurs ont ce jeu en favori.
	 *
	 * Agrégat volontairement non nominatif : c'est un compteur public affiché
	 * dans la fiche du jeu, il ne dit jamais *qui* a mis le jeu en favori.
	 */
	countForGame(igdbGameId: number): Promise<number> {
		return this.prisma.favorite.count({ where: { igdbGameId } });
	}

	async remove(userId: string, igdbGameId: number) {
		await this.prisma.favorite.deleteMany({ where: { userId, igdbGameId } });
	}

	/** Favorites as full game objects, same shape as POST /games. */
	async listGames(userId: string) {
		const favorites = await this.prisma.favorite.findMany({
			where: { userId },
			select: { igdbGameId: true, platformSlug: true },
		});
		if (favorites.length === 0) return [];

		// The platform the user favorited it on disambiguates games released
		// more than once — a regional launch followed by a worldwide one.
		const platformByGame = new Map(
			favorites
				.filter((f) => f.platformSlug)
				.map((f) => [f.igdbGameId, f.platformSlug])
		);

		return this.appService.getGamesByIds(
			favorites.map((f) => f.igdbGameId),
			platformByGame
		);
	}

	// ─── Partage public ────────────────────────────────────────────────────────

	/** Le lien actif de l'utilisateur, s'il en a un. */
	async getShareToken(userId: string): Promise<{ token: string | null }> {
		const user = await this.prisma.user.findUnique({
			where: { id: userId },
			select: { shareToken: true },
		});
		return { token: user?.shareToken ?? null };
	}

	/**
	 * Crée le lien public, ou le fait tourner s'il en existe déjà un.
	 *
	 * Écraser le jeton *est* la révocation : l'ancienne URL cesse aussitôt de
	 * résoudre. C'est ce qui permet de reprendre la main sur un lien parti trop
	 * loin sans avoir à supprimer quoi que ce soit.
	 */
	async createShareToken(userId: string): Promise<{ token: string }> {
		const token = randomBytes(SHARE_TOKEN_BYTES).toString("base64url");
		await this.prisma.user.update({
			where: { id: userId },
			data: { shareToken: token, shareCreatedAt: new Date() },
		});
		return { token };
	}

	async revokeShareToken(userId: string): Promise<void> {
		await this.prisma.user.update({
			where: { id: userId },
			data: { shareToken: null, shareCreatedAt: null },
		});
	}

	/**
	 * La liste derrière un lien public.
	 *
	 * Ne rend que ce que le partage assume : le nom affiché, l'avatar et les
	 * jeux. Ni l'adresse e-mail, ni l'identifiant interne, ni les fournisseurs
	 * d'authentification ne traversent.
	 */
	async publicFavorites(token: string) {
		const user = await this.prisma.user.findUnique({
			where: { shareToken: token },
			select: { id: true, displayName: true, avatarUrl: true },
		});
		if (!user) throw new NotFoundException("Unknown share link");

		return {
			displayName: user.displayName,
			avatarUrl: user.avatarUrl,
			games: await this.listGames(user.id),
		};
	}

	/**
	 * L'image partageable d'une année.
	 *
	 * L'ordre est celui du calendrier : d'abord les sorties datées au jour près,
	 * puis celles connues au mois, au trimestre, à l'année. Trier par date seule
	 * mêlerait les deux — un jeu annoncé « 2026 » est posé au 31/12 et viendrait
	 * se glisser entre deux sorties de décembre, comme s'il en était une.
	 *
	 * Le nom départage à égalité : à liste constante, l'image est identique d'un
	 * appel à l'autre, ce qui est ce que le cache suppose.
	 */
	async renderImage(
		userId: string,
		displayName: string,
		year: number,
		layout: ImageLayout,
		viaShareLink = false
	): Promise<Buffer> {
		const games = await this.listGames(userId);
		const ofYear = games
			.filter((game) => releaseYear(game) === year)
			.sort(
				(a, b) =>
					datePrecisionRank(a.date_precision) -
						datePrecisionRank(b.date_precision) ||
					(a.release_at ?? "").localeCompare(b.release_at ?? "") ||
					a.name.localeCompare(b.name)
			);

		const { buffer, fromCache } = await this.imageService.render(
			ofYear,
			{ displayName, year, layout, siteUrl: SITE_URL },
			userId
		);

		await this.logImageRender(userId, year, layout, fromCache, viaShareLink);
		return buffer;
	}

	/**
	 * La trace d'une image demandée, pour le back-office.
	 *
	 * Écriture volontairement « au mieux » : l'image est déjà dessinée quand on
	 * arrive ici, et une base indisponible n'est pas une raison de refuser au
	 * visiteur ce qu'il est venu chercher. On perd une ligne de statistique,
	 * pas la fonctionnalité.
	 */
	private async logImageRender(
		userId: string,
		year: number,
		layout: ImageLayout,
		cached: boolean,
		viaShareLink: boolean
	): Promise<void> {
		try {
			await this.prisma.shareImageRender.create({
				data: { userId, year, layout, cached, viaShareLink },
			});
		} catch (err) {
			this.logger.warn(`Share image not logged (user ${userId}): ${err}`);
		}
	}

	/** L'image derrière un lien public, sans jamais exposer l'id interne. */
	async renderPublicImage(token: string, year: number, layout: ImageLayout) {
		const user = await this.prisma.user.findUnique({
			where: { shareToken: token },
			select: { id: true, displayName: true },
		});
		if (!user) throw new NotFoundException("Unknown share link");

		return this.renderImage(user.id, user.displayName, year, layout, true);
	}
}

/**
 * L'année de sortie d'un jeu enrichi.
 *
 * `release_at` (ISO) et non `date` (« JJ/MM/AAAA ») : ce dernier est lu comme
 * M/J/A par `Date`, ce qui range un jeu dans la mauvaise année une fois sur
 * deux. Même raisonnement que `releaseDate` côté front.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function releaseYear(game: any): number | null {
	if (!game?.release_at) return null;
	const parsed = new Date(game.release_at);
	return Number.isNaN(parsed.getTime()) ? null : parsed.getUTCFullYear();
}
